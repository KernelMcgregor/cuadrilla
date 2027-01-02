"""Codex in headless mode: `codex exec --json`.

Options go through `-c key=value` overrides rather than flags because
`codex exec resume` accepts only a subset of the flags of `codex exec`.
"""

from __future__ import annotations

import json
import os
import subprocess
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlsplit

from ..models import CHECKLIST, DONE, IN_PROGRESS, PENDING, Agent, Checklist, Event, Step, Usage
from ..redact import redact
from . import kit
from .base import (
    FileEdit,
    Invocation,
    QuickTurn,
    RunContext,
    ToolCall,
    brief,
    tool_output,
    wired,
)

DEFAULT_SANDBOX = "workspace-write"
ROLLOUT_TAIL_BYTES = 2 << 20  # where the last token_count of a rollout file is looked for
# `/compact` does not work in `codex exec resume` (the model only reads it); a turn with a
# lower model_auto_compact_token_limit compacts at its start. The model sees this prompt.
COMPACT_PROMPT = (
    "[orch] This turn only compacts the conversation; there is nothing to do."
    " Reply with the single word: compacted"
)
MODEL_LIST_TIMEOUT = 15


def request_model_list() -> str:
    """The output of `codex debug models`: the models the installed Codex offers for this
    account, as JSON. Raises OSError or subprocess.SubprocessError."""
    return kit.run_cli(["codex", "debug", "models"], MODEL_LIST_TIMEOUT)[1]


def _lookup_models() -> kit.Models:
    """The listed models; none when the CLI is missing or fails."""
    try:
        return parse_model_list(request_model_list()), None
    except OSError, subprocess.SubprocessError:
        return [], None


def _toml(value: object) -> str:
    """JSON scalars, strings and arrays are valid TOML; tables need inline syntax."""
    if isinstance(value, dict):
        return "{" + ", ".join(f"{key} = {_toml(item)}" for key, item in value.items()) + "}"
    return json.dumps(value)


def parse_model_list(output: str) -> list[str]:
    """The listed model slugs of `codex debug models`; [] for anything unexpected."""
    try:
        catalog = json.loads(output)
    except json.JSONDecodeError:
        return []
    entries = catalog.get("models", []) if isinstance(catalog, dict) else catalog
    if not isinstance(entries, list):
        return []
    return [
        m["slug"]
        for m in entries
        if isinstance(m, dict) and m.get("slug") and m.get("visibility") == "list"
    ]


class CodexProvider:
    name = "codex"
    efforts = ("low", "medium", "high", "xhigh")
    compact_needs_size = True  # compaction lowers model_auto_compact_token_limit below it
    label = "Codex"
    description = "OpenAI's coding agent CLI, run as codex exec --json"
    executable = "codex"
    version_args = ("--version",)
    login_args = None  # not checked: no check known to be offline and free of prompts
    reports_cost = False
    role_prompt = "first_turn"
    limits = (
        "reports no cost: budgets do not count its turns",
        "gets its role prompt and attribution only in the first turn",
        "compacts without instructions, once its context size is known",
        "runs commands in its sandbox at every level of the automation profile, and never asks",
        "of the loadout only `codex_user_config` applies: `tools` and `memory` do not restrict it",
    )
    # Facts about the CLI as data of the provider (base.Provider's optional facts): its
    # attribution, what a change of model or effort does to the prompt cache, its config
    # home's variable, whether it reports the context size and takes capabilities' MCP servers.
    reports_context = True
    carries_mcp_servers = False
    credit = kit.Credit("[Codex](https://github.com/openai/codex)", kit.TRAILER_IF_ADDED)
    cache_effect = {"model": "restarts", "effort": "keeps"}
    config_env = ("CODEX_HOME",)
    quick_turn = QuickTurn("gpt-6-luna", "low", "read-only")

    model_vendor = "openai"
    # An empty list (the CLI missing or failing) is asked for again.
    catalog = kit.ModelCatalog(_lookup_models, retry_when=lambda models, note: not models)

    def models(self) -> list[str]:
        """The models the installed Codex offers for this account. Asked once per process;
        an empty answer is asked for again once it is kit.MODEL_LIST_RETRY_SECONDS old."""
        return self.catalog.models(self)

    def invocation(self, ctx: RunContext) -> Invocation:
        agent = ctx.agent
        argv = ["codex", "exec"]
        if agent.session_id:
            argv += ["resume", agent.session_id]
        argv += ["--json", "--skip-git-repo-check"]
        if not ctx.loadout.codex_user_config:
            argv.append("--ignore-user-config")  # accepted by `exec resume` too
        argv += ["-c", f"sandbox_mode={_toml(agent.permission or DEFAULT_SANDBOX)}"]
        if ctx.may:
            # Nobody answers `codex exec`: what its sandbox refuses fails, and the turn goes on.
            # Every level is the same: Codex cannot edit without running commands, and takes
            # no deny list for a turn, so it never leaves the sandbox.
            argv += ["-c", 'approval_policy="never"']
        if ctx.writable_dirs:
            argv += ["-c", f"sandbox_workspace_write.writable_roots={_toml(ctx.writable_dirs)}"]
        if ctx.model:
            argv += ["-m", ctx.model]
        if ctx.effort:
            argv += ["-c", f"model_reasoning_effort={_toml(ctx.effort)}"]
        if ctx.mcp:
            own = kit.own_server_entry(ctx.mcp)
            for key in ("command", "args", "env"):
                argv += ["-c", f"mcp_servers.orch.{key}={_toml(own[key])}"]
            # Waiting on sub-agents is a long tool call.
            argv += ["-c", "mcp_servers.orch.tool_timeout_sec=3600"]
            # Without the user's approvals_reviewer, exec rejects MCP calls that need approval.
            argv += ["-c", 'mcp_servers.orch.default_tools_approval_mode="approve"']
            if not ctx.lead:  # the messaging tools only
                tools = _toml(list(kit.MESSAGING_TOOLS))
                argv += ["-c", f"mcp_servers.orch.enabled_tools={tools}"]
        if ctx.compact_below:
            argv += ["-c", f"model_auto_compact_token_limit={int(ctx.compact_below)}"]
        if ctx.output_schema:
            argv += ["--output-schema", str(kit.schema_file(ctx))]
        extra_argv, extra_env = wired(ctx.wirings)  # no capability has a Codex wiring yet
        argv += extra_argv
        argv.append("-")
        # Codex has no system-prompt flag for exec; the role opens the first turn instead.
        return Invocation(argv=argv, stdin=kit.with_role_prefix(ctx), env=extra_env)

    def stream(self) -> Stream:
        return Stream()

    def parse(self, line: str) -> list[Event]:
        return Stream().feed(line)

    def attach_command(self, agent: Agent) -> list[str]:
        return ["codex", "resume", agent.session_id or ""]

    @staticmethod
    def session_gone(agent: Agent) -> bool:
        """No rollout file has the thread, while other threads have one (so the files are
        where this looks). `codex exec resume` may start a new thread then without a word."""
        if not agent.session_id or rollout_file(agent.session_id):
            return False
        home = codex_home()
        try:
            if any((home / "archived_sessions").glob(f"rollout-*-{agent.session_id}.jsonl*")):
                return False
            if any((home / "sessions").glob(f"*/*/*/rollout-*-{agent.session_id}.jsonl*")):
                return False  # compressed
            return any((home / "sessions").glob("*/*/*/rollout-*.jsonl*"))
        except OSError, ValueError:
            return False

    @staticmethod
    def lost_session(error: str) -> bool:
        return "no rollout found for thread id" in error.lower()

    @staticmethod
    def compact_prompt(instructions: str | None) -> str:
        if instructions:
            raise ValueError("Codex compacts on its own terms: instructions are not supported")
        return COMPACT_PROMPT

    @staticmethod
    def context_after(session_id: str, since: str) -> Usage | None:
        """The conversation's size from the thread's rollout file (the `--json` stream has
        no window, and its usage is the thread total): the last `token_count` event's
        `last_token_usage.input_tokens` (cached tokens included) and
        `model_context_window` (the model's window less Codex's reserve, e.g. 95% of
        272000); a `compacted` entry after it leaves the size unknown (the `token_count`
        a compaction writes has `input_tokens` 0 and is no measure). Compactions written
        at or after `since` are reported too. The file format is not documented (seen with
        codex-cli 0.155.1): anything unexpected gives None."""
        path = rollout_file(session_id)
        if path is None:
            return None
        try:
            with path.open("rb") as file:
                file.seek(0, os.SEEK_END)
                file.seek(max(0, file.tell() - ROLLOUT_TAIL_BYTES))
                lines = file.read().splitlines()
        except OSError:
            return None
        start = _when(since)
        usage, compactions, sized = Usage(), 0, False
        for line in reversed(lines):
            try:
                entry = json.loads(line)
            except ValueError:
                continue
            if not isinstance(entry, dict):
                continue
            payload = entry.get("payload")
            payload = payload if isinstance(payload, dict) else {}
            when = _when(entry.get("timestamp"))
            recent = start is not None and when is not None and when >= start
            if entry.get("type") == "compacted":
                if recent:
                    compactions += 1
                sized = True  # the size before this compaction is no longer the size
            elif not sized and payload.get("type") == "token_count":
                info = payload.get("info")
                info = info if isinstance(info, dict) else {}
                last = info.get("last_token_usage")
                tokens = last.get("input_tokens") if isinstance(last, dict) else None
                window = info.get("model_context_window")
                if isinstance(tokens, int) and tokens > 0:  # 0: written by a compaction
                    usage.context_tokens = tokens
                    usage.context_window = window if isinstance(window, int) else None
                    sized = True
            if sized and not recent:
                break
        if compactions:
            usage.compact_trigger = "auto"
        if usage.context_tokens is None and not compactions:
            return None
        return usage


class Stream(kit.JsonLines):
    """The events of `codex exec --json`. A tool call is reported once it has ended; its
    `item.started` line only says since when it ran."""

    def __init__(self) -> None:
        self.started: dict[Any, float] = {}  # by item id

    def on_json(self, data: dict) -> list[Event]:
        kind = data.get("type")
        if kind == "thread.started":
            return [Event("session", session_id=data.get("thread_id"))]
        item = data.get("item")
        if isinstance(item, dict) and item.get("type") == "todo_list":
            return self._plan(item, running=kind != "item.completed")
        if kind == "item.started":
            self.started[data.get("item", {}).get("id")] = time.monotonic()
            return []
        if kind == "item.completed":
            item = data.get("item", {})
            events, began = self._item(item), self.started.pop(item.get("id"), None)
            for event in events:
                if event.call and began is not None:
                    event.call.duration_ms = round((time.monotonic() - began) * 1000)
            return events
        if kind == "turn.completed":
            # The text is the last agent_message; the runner keeps it.
            return [Event("result", usage=self._usage(data.get("usage")))]
        if kind == "turn.failed":
            return [
                Event("result", brief(data.get("error", {}).get("message"), 2000), is_error=True)
            ]
        if kind == "error":
            return [Event("error", brief(data.get("message"), 2000))]
        return []

    @staticmethod
    def _usage(usage: object) -> Usage | None:
        """Token counts of `turn.completed`. Codex reports no cost.

        On `codex exec resume` the figures are totals for the whole thread, not for this
        turn (verified with codex-cli 0.155.1), so they are marked cumulative. Codex counts
        cached tokens inside `input_tokens`; they are moved out to match Claude's meaning.
        """
        if not isinstance(usage, dict) or not usage:
            return None
        cached = int(usage.get("cached_input_tokens") or 0)
        return Usage(
            input_tokens=int(usage.get("input_tokens") or 0) - cached,
            output_tokens=int(usage.get("output_tokens") or 0),
            cache_read_tokens=cached,
            cache_creation_tokens=int(usage.get("cache_write_input_tokens") or 0),
            cumulative=True,
        )

    @staticmethod
    def _plan(item: dict, running: bool) -> list[Event]:
        """The agent's plan, whole each time: started, updated, and completed as the turn ends.
        The stream only says which steps are completed; while the turn runs, the first one
        that is not is taken to be in progress."""
        steps = []
        for entry in item.get("items") or []:
            if isinstance(entry, dict) and isinstance(entry.get("text"), str):
                steps.append(Step(entry["text"], DONE if entry.get("completed") else PENDING))
        if running and (following := next((s for s in steps if s.state == PENDING), None)):
            following.state = IN_PROGRESS
        return [Event(CHECKLIST, checklist=Checklist(steps))]

    @staticmethod
    def _ok(item: dict) -> bool | None:
        return {"completed": True, "failed": False}.get(str(item.get("status")))

    @staticmethod
    def _item(item: dict) -> list[Event]:
        kind = item.get("type")
        if kind == "agent_message":
            return [Event("text", item.get("text", ""))]
        if kind == "command_execution":
            command, code = item.get("command"), item.get("exit_code")
            ok = None if code is None else code == 0
            output = tool_output(item.get("aggregated_output"))
            call = ToolCall("shell", {"command": command}, item.get("id"), ok, output, code)
            return [Event("tool", f"shell {brief(command)} -> exit {code}", call=call)]
        if kind == "file_change":
            changes = ", ".join(
                f"{change.get('kind')} {change.get('path')}" for change in item.get("changes", [])
            )
            given = {"changes": item.get("changes", [])}
            call = ToolCall("edit", given, item.get("id"), Stream._ok(item))
            if call.ok:
                call.edits = [file_edit(change) for change in item.get("changes", [])]
            return [Event("tool", f"edit {redact(changes)}", call=call)]
        if kind == "mcp_tool_call":
            name, given = f"{item.get('server')}.{item.get('tool')}", item.get("arguments")
            result, error = item.get("result"), item.get("error")
            content = result.get("content") if isinstance(result, dict) else result
            if isinstance(error, dict):
                error = error.get("message") or error
            call = ToolCall(
                name, given, item.get("id"), Stream._ok(item), tool_output(error or content)
            )
            return [Event("tool", f"{name} {brief(given)}", call=call)]
        if kind == "web_search":
            call = ToolCall("web_search", {"query": item.get("query")}, item.get("id"), True)
            return [Event("tool", f"web_search {brief(item.get('query'))}", call=call)]
        if kind == "error":
            return [Event("info", brief(item.get("message"), 1000))]
        return []


def file_edit(change: dict) -> FileEdit:
    """A file of a `file_change` item, which has no diff: its path, what was done to it (`kind`)
    and, for a moved file, where to (`move_path_uri`, a file URI)."""
    edit = FileEdit(str(change.get("path")), change.get("kind"))
    moved = change.get("move_path_uri")
    if isinstance(moved, str) and moved.startswith("file://"):
        edit.path, edit.old_path = unquote(urlsplit(moved).path), edit.path
    return edit


def _when(stamp: object) -> datetime | None:
    if not isinstance(stamp, str):
        return None
    try:
        when = datetime.fromisoformat(stamp)
    except ValueError:
        return None
    return when if when.tzinfo else when.replace(tzinfo=UTC)


def codex_home() -> Path:
    return Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")


def rollout_file(thread_id: str) -> Path | None:
    """`$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl`, if it exists."""
    if not thread_id or "/" in thread_id or "*" in thread_id:
        return None
    try:
        found = sorted((codex_home() / "sessions").glob(f"*/*/*/rollout-*-{thread_id}.jsonl"))
    except OSError:
        return None
    return found[-1] if found else None
