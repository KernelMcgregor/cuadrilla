"""Cursor's CLI in headless mode: `cursor-agent -p --output-format stream-json`.

The installer links the CLI as `agent` and as `cursor-agent`. cuadrilla runs the second name:
the Grok Build CLI (`grok`, which Cursor's own site points to since the end of 2026) installs an
`agent` as well, with other options. `min_version` keeps that CLI out (its versions are 2.x,
Cursor's are dates).

The CLI takes a turn's permissions and MCP servers from files only, so each agent has a
configuration folder of its own (CURSOR_CONFIG_DIR, in config.agent_files_dir):

- `cli-config.json`: the user's own settings with the turn's permissions on top, written for
  the turn and removed with it (the CLI keeps the account's name and email there).
- `chats`: a link to the user's, where the CLI keeps its chats, so `cursor-agent --resume`
  finds them outside cuadrilla too.

The login is not in that folder (the macOS keychain, else `auth.json` elsewhere). The `orch` MCP
server comes as a local plugin (`--plugin-dir`): a plugin's server starts without the approval
that `--approve-mcps` would give to every server of the project as well.

The facts about the CLI were read from the published package 2026.12.15 and its archived
documentation, not observed with a signed-in CLI.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
from collections.abc import Callable
from pathlib import Path
from typing import Any

from .. import config
from . import kit
from .base import (
    TOOL_DONE,
    Agent,
    Event,
    FileEdit,
    Invocation,
    QuickTurn,
    RunContext,
    ToolCall,
    Usage,
    brief,
    tool_output,
    wired,
)

EXECUTABLE = "cursor-agent"
TODO_TOOL = "updateTodos"
DEFAULT_PERMISSION = "default"  # the sandbox; what would ask for approval is rejected
PERMISSIONS = (DEFAULT_PERMISSION, "force")
MODEL_LIST_TIMEOUT = 15
# In bytes: Linux takes no single argument of 128 KiB or more. A longer prompt goes to stdin,
# which the CLI reads when it is given no prompt argument.
MAX_ARGV_PROMPT = 100_000

CONFIG_HOME = "cursor-config-home"
SETTINGS_FILE = "cli-config.json"
CHATS = "chats"
# The user's own configuration folder, for what a turn starts (a lead's sub-agents): there
# CURSOR_CONFIG_DIR names the agent's.
USER_DIR_ENV = "ORCH_CURSOR_USER_DIR"
PLUGIN_DIR = "cursor-plugin"
PLUGIN = kit.OWN_SERVER
PLUGIN_SERVER = f"plugin-{PLUGIN}-{kit.OWN_SERVER}"  # how the CLI names a plugin's server
KEY_VARIABLES = ("CURSOR_API_KEY", "CURSOR_AUTH_TOKEN")

ANSI = re.compile(r"\x1b\[[0-9;]*m")
MODEL_LINE = re.compile(r"(\S+) - (.+?)(?: \((?:current|default)[^)]*\))?")
# The CLI's message when a team turned `-p` off (exit 1, before the prompt is sent).
HEADLESS_OFF_TEXT = "administrator has disabled headless"
HEADLESS_OFF = (
    f"Cursor's headless mode is turned off by your team's administrator, and {config.PROJECT_NAME} runs"
    " agents in that mode: ask them to turn it on, or use another provider"
)


def model_argument(model: str | None, effort: str | None, notes: list[str]) -> str | None:
    """`--model`'s value: `model[effort=high]`. A model that names an effort of its own keeps
    it; an effort without a model is ignored, with a note."""
    if not model:
        if effort:
            notes.append(f"effort {effort} is ignored: Cursor needs a model for an effort")
        return None
    if not effort or "effort=" in model:
        return model
    if model.endswith("]"):
        return f"{model[:-1]},effort={effort}]"
    return f"{model}[effort={effort}]"


def user_config_dir() -> Path:
    """The user's own configuration folder, as the CLI finds it."""
    named = os.environ.get(USER_DIR_ENV) or os.environ.get("CURSOR_CONFIG_DIR")
    if named:
        return Path(named)
    xdg = os.environ.get("XDG_CONFIG_HOME")
    return Path(xdg) / "cursor" if xdg else Path.home() / ".cursor"


def turn_settings(ctx: RunContext, permission: str) -> dict[str, Any]:
    """The turn's `cli-config.json`: the user's settings (none when they cannot be read), the
    `orch` server's tools allowed, Cursor's own attribution off unless the turn has it,
    and in the default mode no approval mode of the user's that would lift the sandbox."""
    try:
        settings = json.loads((user_config_dir() / SETTINGS_FILE).read_text(encoding="utf-8"))
    except OSError, ValueError:
        settings = None
    if not isinstance(settings, dict):
        settings = {}
    settings = {"version": 1, "editor": {"vimMode": False}, **settings}
    rules = settings.get("permissions")
    rules = rules if isinstance(rules, dict) else {}
    allow, deny = (
        list(rules[key]) if isinstance(rules.get(key), list) else [] for key in ("allow", "deny")
    )
    if ctx.mcp:  # an agent that is not a lead: the messaging tools only
        tools = ("*",) if ctx.lead else kit.MESSAGING_TOOLS
        allow += [f"Mcp({PLUGIN_SERVER}:{tool})" for tool in tools]
    if ctx.may:
        # Cursor's rules name a command, not its arguments: the rest of the deny list is out of
        # their reach, so no level leaves the sandbox.
        bare = (each.removesuffix(" *") for each in ctx.denied)
        deny += [f"Shell({command})" for command in bare if not re.search(r"[\s*]", command)]
    if permission == kit.ANSWER:  # not even what the user allows in their own sessions
        allow = []
    settings["permissions"] = {**rules, "allow": allow, "deny": deny}
    if permission != "force":
        settings["approvalMode"] = "allowlist"
    if not ctx.attribution:
        settings["attribution"] = {"attributeCommitsToAgent": False, "attributePRsToAgent": False}
    return settings


def link_chats(home: Path) -> None:
    """The agent's `chats` as a link to the user's; one that is there already stays."""
    link = home / CHATS
    if link.is_symlink() or link.exists():
        return
    chats = user_config_dir() / CHATS
    chats.mkdir(parents=True, exist_ok=True)
    link.symlink_to(chats.resolve(), target_is_directory=True)


def write_plugin(folder: Path) -> None:
    """The local plugin's manifest; its servers are in the private `.mcp.json` beside it."""
    manifest = folder / ".cursor-plugin" / "plugin.json"
    manifest.parent.mkdir(mode=config.PRIVATE_DIR_MODE, parents=True, exist_ok=True)
    manifest.write_text(json.dumps({"name": PLUGIN}), encoding="utf-8")


def request_model_list() -> str:
    """The output of `cursor-agent models`: the account's models. Raises OSError or
    subprocess.SubprocessError."""
    code, out, err = kit.run_cli([EXECUTABLE, "models"], MODEL_LIST_TIMEOUT)
    if code:
        raise subprocess.SubprocessError(f"exit {code}: {brief(err, 200)}")
    return out


def parse_model_list(output: str) -> list[tuple[str, str]]:
    """The `id - Name` lines of `cursor-agent models` as (id, name); the rest is skipped."""
    lines = (ANSI.sub("", line).strip() for line in output.splitlines())
    return [match.groups() for line in lines if (match := MODEL_LINE.fullmatch(line))]


def _lookup_models() -> kit.Models:
    """The listed models; none when the CLI is missing or fails."""
    try:
        return parse_model_list(request_model_list()), None
    except OSError, subprocess.SubprocessError:
        return [], None


def headless_marker() -> Path:
    """Exists from a turn that found headless mode turned off until one that starts.
    One for the home, whatever the agent: the login is the user's, and so is its team."""
    return config.private_dir() / "cursor-headless-off"


def headless_works() -> None:
    headless_marker().unlink(missing_ok=True)


class CursorProvider:
    name = "cursor"
    efforts = ("low", "medium", "high", "xhigh", "max")  # a model may lack one
    label = "Cursor"
    description = "Cursor's coding agent CLI, run as cursor-agent -p --output-format stream-json"
    executable = EXECUTABLE
    version_args = ("--version",)
    min_version = (2026, 1)  # versions are dates; the grok CLI under this name is 2.x
    # Asks Cursor for the account's name when logged in; an unreachable service still answers.
    login_args = ("status", "--format", "json")
    reports_cost = False
    role_prompt = "first_turn"
    limits = (
        "reports no cost: budgets do not count its turns",
        "gets its role prompt and attribution only in the first turn",
        "cannot compact: Cursor compacts on its own, and that is not reported",
        "does not report the context size",
        "asks for an answer schema in the prompt without enforcing it",
        f"takes no MCP servers added in {config.PROJECT_NAME} (`mcp:<name>`) yet, as Codex; the"
        " `orch` server it does",
        "of the loadout nothing applies: the user's Cursor rules, MCP servers, plugins and hooks"
        " load as in the user's own sessions",
        "does not run while a team's administrator has headless mode turned off",
        "shows the prompt in the process list, where other users of the machine may read it",
    )
    reports_context = False
    carries_mcp_servers = False
    credit = kit.Credit("[Cursor](https://cursor.com/cli)", kit.TRAILER_IF_ADDED)
    cache_effect = {"model": "restarts", "effort": "may restart"}
    config_env = ("CURSOR_CONFIG_DIR", "CURSOR_DATA_DIR")
    # Cursor's own cheapest, which every paid plan includes; cheaper ones of other vendors are
    # billed apart, and not on every plan. It takes no effort.
    quick_turn = QuickTurn("composer-2.5", None, kit.ANSWER)

    # An empty list (the CLI missing, failing or logged out) is asked for again.
    catalog = kit.ModelCatalog(_lookup_models, retry_when=lambda models, note: not models)

    # Whether the last invocation asked for a structured answer: its stream reads one then.
    # One turn per runner process.
    _structured = False

    def models(self) -> list[tuple[str, str]]:
        """What `cursor-agent models` lists. Asked once per process; an empty answer is asked
        for again once it is kit.MODEL_LIST_RETRY_SECONDS old."""
        return self.catalog.models(self)

    @staticmethod
    def logged_in(output: str) -> bool | str | None:
        """Reads `cursor-agent status --format json`. A key in the environment is not seen
        there, and headless mode that the last turn found turned off is no matter of the
        login: a text for either, which leaves the CLI usable."""
        try:
            status = json.loads(output)
        except ValueError:
            return None
        if not isinstance(status, dict) or "isAuthenticated" not in status:
            return None
        if not status["isAuthenticated"]:
            key = next((name for name in KEY_VARIABLES if os.environ.get(name)), None)
            if key is None:
                return False
            return f"no login listed by `{EXECUTABLE} status`, but {key} is set"
        return HEADLESS_OFF if headless_marker().exists() else True

    @staticmethod
    def failure(stderr: str) -> str | None:
        """Why a turn without a result failed. Headless mode turned off is remembered for the
        availability check (logged_in)."""
        text = ANSI.sub("", stderr).strip()
        if HEADLESS_OFF_TEXT in text:
            headless_marker().touch()
            return HEADLESS_OFF
        return text[-1500:] or None

    def invocation(self, ctx: RunContext) -> Invocation:
        agent = ctx.agent
        permission = agent.permission or DEFAULT_PERMISSION
        if permission not in (*PERMISSIONS, kit.ANSWER):
            raise ValueError(
                f"Cursor takes the permission mode {' or '.join(PERMISSIONS)}, not {permission!r}"
            )
        notes: list[str] = []
        # --trust: headless mode refuses a folder nobody has trusted, as a new worktree is.
        argv = [EXECUTABLE, "-p", "--output-format", "stream-json", "--trust"]
        if agent.session_id:
            argv += ["--resume", agent.session_id]
        argv += ["--force"] if permission == "force" else ["--sandbox", "enabled"]
        if permission == kit.ANSWER:
            argv += ["--mode", "ask"]  # read-only
        for directory in ctx.writable_dirs:
            argv += ["--add-dir", directory]
        model = model_argument(ctx.model, ctx.effort, notes)
        if model:
            argv += ["--model", model]
        config.private_dir()  # its mode, before anything is made in it
        own, user = config.agent_files_dir(agent.id), user_config_dir()
        home = own / CONFIG_HOME
        home.mkdir(mode=config.PRIVATE_DIR_MODE, parents=True, exist_ok=True)
        link_chats(home)
        files = {home / SETTINGS_FILE: json.dumps(turn_settings(ctx, permission), indent=2)}
        if ctx.mcp:
            plugin = own / PLUGIN_DIR
            write_plugin(plugin)
            server = kit.own_server_entry(ctx.mcp)
            server["env"] = {**server["env"], USER_DIR_ENV: str(user)}
            files[plugin / ".mcp.json"] = json.dumps({"mcpServers": {kit.OWN_SERVER: server}})
            argv += ["--plugin-dir", str(plugin)]
        extra_argv, extra_env = wired(ctx.wirings)  # no capability has a Cursor wiring yet
        argv += extra_argv
        prompt = kit.schema_in_prompt(kit.with_role_prefix(ctx), ctx.output_schema)
        # A single word could be read as a subcommand (`login`), even after `--`.
        in_argv = len(prompt.encode()) <= MAX_ARGV_PROMPT and len(prompt.split()) > 1
        if in_argv:
            argv += ["--", prompt]
        self._structured = bool(ctx.output_schema)
        return Invocation(
            argv=argv,
            stdin="" if in_argv else prompt,
            env={**extra_env, "CURSOR_CONFIG_DIR": str(home), USER_DIR_ENV: str(user)},
            private_files=files,
            notes=notes,
        )

    @staticmethod
    def session_gone(agent: Agent) -> bool:
        """No folder `chats/<workspace>/<chat id>` is left of the chat, while other chats have
        theirs with its `store.db` (so they are where this looks)."""
        chat = agent.session_id or ""
        if not re.fullmatch(r"[\w-]+", chat):
            return False
        chats = user_config_dir() / CHATS
        try:
            return not any(chats.glob(f"*/{chat}")) and any(chats.glob("*/*/store.db"))
        except OSError:
            return False

    def stream(self) -> Stream:
        return Stream(structured=self._structured, started=headless_works)

    def parse(self, line: str) -> list[Event]:
        return Stream().feed(line)

    def attach_command(self, agent: Agent) -> list[str]:
        return [EXECUTABLE, "--resume", agent.session_id or ""]


class Stream(kit.JsonLines):
    """The events of `cursor-agent -p --output-format stream-json`: the text comes in whole
    pieces, before each tool call and at the end. Only a turn that succeeded has a `result`
    line; a failed one writes to stderr and exits with 1 (CursorProvider.failure).
    `started`: called once the turn has begun."""

    def __init__(self, structured: bool = False, started: Callable[[], None] | None = None) -> None:
        self.structured = structured
        self.started = started
        self.last_text = ""

    def on_json(self, data: dict) -> list[Event]:
        kind, subtype = data.get("type"), data.get("subtype")
        if kind == "system" and subtype == "init":
            if self.started:
                self.started()
            return [Event("session", session_id=data.get("session_id"), model=data.get("model"))]
        if kind == "assistant":
            text = self._text(data.get("message"))
            if not text.strip():
                return []
            self.last_text = text
            return [Event("text", text)]
        if kind == "tool_call":
            return self._tool(data.get("tool_call"), subtype, data.get("call_id"))
        if kind == "retry" and subtype == "starting":
            return [Event("info", f"retry {data.get('attempt')}")]
        if kind == "connection" and subtype == "reconnecting":
            attempt = data.get("attempt")
            return [Event("info", f"connection lost, reconnecting (attempt {attempt})")]
        if kind == "error":
            return [Event("error", brief(data.get("message") or data.get("error"), 2000))]
        if kind == "result":
            # `result` is all the turn's text run together: the answer is the last piece.
            text = self.last_text or str(data.get("result") or "")
            return [
                Event(
                    "result",
                    text,
                    is_error=bool(data.get("is_error")),
                    structured=kit.extract_json(text) if self.structured else None,
                    usage=self._usage(data.get("usage")),
                )
            ]
        return []

    @staticmethod
    def _text(message: Any) -> str:
        content = message.get("content") if isinstance(message, dict) else None
        parts = content if isinstance(content, list) else []
        texts = [part.get("text") for part in parts if isinstance(part, dict)]
        return "".join(text for text in texts if isinstance(text, str))

    @staticmethod
    def _usage(usage: Any) -> Usage | None:
        """The turn's tokens, over all its model requests; the CLI has already taken the
        cached ones out of `inputTokens`. No cost, and no size of the conversation."""
        if not isinstance(usage, dict) or not usage:
            return None
        return Usage(
            input_tokens=int(usage.get("inputTokens") or 0),
            output_tokens=int(usage.get("outputTokens") or 0),
            cache_read_tokens=int(usage.get("cacheReadTokens") or 0),
            cache_creation_tokens=int(usage.get("cacheWriteTokens") or 0),
        )

    @staticmethod
    def _tool(call: Any, subtype: Any, call_id: Any) -> list[Event]:
        """A call is one object named after its tool: `{"readToolCall": {args, result}}`; a
        result is one named after its outcome: `{"success": {…}}`, `{"error": {…}}`, …"""
        found = call.items() if isinstance(call, dict) else ()
        named = [(k, v) for k, v in found if k.endswith("ToolCall") and isinstance(v, dict)]
        if not named:
            return []
        key, body = named[0]
        if subtype == "completed":
            result = body.get("result")
            result = result if isinstance(result, dict) else {}
            error = result.get("error")
            if not error:
                outcome = next(iter(result.values()), None)
                done = ToolCall(id=call_id, output=tool_output(outcome))
                done.ok = "success" in result if result else None
                if isinstance(outcome, dict):
                    Stream._ended(done, key, result, outcome)
                return [Event(TOOL_DONE, call=done)] if call_id else []
            if isinstance(error, dict):
                error = error.get("errorMessage") or error.get("error") or error
            failed = ToolCall(id=call_id, ok=False, output=tool_output(error))
            return [Event("tool_result", "error: " + brief(error), call=failed)]
        name, args = key.removesuffix("ToolCall"), body.get("args")
        if name == "mcp" and isinstance(args, dict):
            name = f"{args.get('providerIdentifier')}.{args.get('toolName')}"
            args = args.get("args")
        args = args if args is not None else {}
        events = [Event("tool", f"{name} {brief(args)}", call=ToolCall(name, args, call_id))]
        if name == TODO_TOOL and isinstance(args, dict):  # the whole list, or some of its steps
            events += kit.checklist(args.get("todos"), merge=args.get("merge") is True)
        return events

    @staticmethod
    def _ended(done: ToolCall, key: str, result: dict, outcome: dict) -> None:
        """A command's exit code, or the file an edit wrote. A field that has its default (0, an
        empty text) is left out of the line."""
        path = outcome.get("path")
        if key == "shellToolCall" and result.get("isBackground"):
            done.ok = None
        elif key == "shellToolCall" and ("success" in result or "failure" in result):
            done.exit_code = outcome.get("exitCode", 0)
        elif done.ok and key == "editToolCall" and path:
            before = outcome.get("beforeFullFileContent")  # missing: perhaps a new file
            texts = None if before is None else (before, outcome.get("afterFullFileContent", ""))
            done.edits = [FileEdit(path, texts=texts)]
        elif done.ok and key == "deleteToolCall" and path:
            before = outcome.get("prevContent")
            done.edits = [
                FileEdit(path, "delete", texts=None if before is None else (before, None))
            ]
