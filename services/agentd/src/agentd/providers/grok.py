"""Grok Build's CLI in headless mode: `grok --prompt-file <file> --output-format streaming-json`.

Cursor became Grok Build at the end of November 2026, and its new CLI, `grok` (2.x), runs
Cursor's agent harness; it succeeds Cursor's own CLI (providers/cursor.py). `--prompt-file`
starts headless mode as `-p` does, and keeps the prompt out of the process list.

A new session gets its id up front (`--session-id`): the `streaming-json` stream names it only
in its last line, and a turn that fails has none. A later turn resumes it (`--resume`).

The CLI takes MCP servers from its `config.toml` only: `--plugin-dir` loads a plugin's hooks
alone on its background-service route, and the GROK_CONFIG overlay cannot add a server. So
each agent has a Grok home of its own (GROK_HOME, in config.agent_files_dir), as each Cursor
agent has a configuration folder:

- `config.toml`: the user's own with the `orch` server added, written for the turn and removed
  with it.
- everything else of the user's home (`auth.json`, `sessions`, `trusted_folders.toml`, ...) as a
  link to the user's, so the login and the sessions are the user's own and
  `grok --resume` finds an agent's session in the user's own list too.

In the `default` permission mode the turn runs in `dontAsk`: what no allow rule covers is
refused without asking. The rules allow reads, shell commands (not on
    a profile that only lets it edit), edits in the agent's worktree
and the folders it may write, and the `orch` tools the agent may call.

The facts about the CLI were read from docs.grok.com/build and from the reference the published
binary 2.0.25 carries, not observed with a signed-in CLI: in particular the lines of
`grok models`, the `exit_code` in a shell call's output (a field name in the binary), and whether
the CLI keeps a linked `auth.json` a link when it renews the login.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import tomllib
import uuid
from collections.abc import Iterable
from pathlib import Path
from typing import Any

from .. import config, permissions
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

EXECUTABLE = "grok"
DEFAULT_PERMISSION = "default"  # dontAsk with the turn's allow rules
ALWAYS_APPROVE = "always-approve"
PERMISSIONS = (DEFAULT_PERMISSION, ALWAYS_APPROVE)
# What a small question (kit.ANSWER) is denied, whatever the user's own rules allow.
ANSWER_DENIED = ("Bash", "Edit", "Write", "MCPTool")
# The models for one, the cheapest first: a subscription's, and an API key's.
QUICK_MODELS = ("composer-2.5", "grok-4.3")
MODEL_LIST_TIMEOUT = 15
# An hour, as for the other providers: the longest wait of the `orch` tools
# (mcp_server.MAX_WAIT_SECONDS) fits in it.
OWN_SERVER_TIMEOUT_SECONDS = 3600

HOME_DIR = "grok-home"
CONFIG_FILE = "config.toml"
PROMPT_FILE = "prompt.md"
SESSIONS = "sessions"
AUTH_FILE = "auth.json"
# The user's own Grok home, for what a turn starts (a lead's sub-agents): there GROK_HOME
# names the agent's.
USER_HOME_ENV = "ORCH_GROK_USER_HOME"
KEY_VARIABLE = "XAI_API_KEY"
# How the stream ends a turn that answered; any other stop reason is no success.
ANSWERED = "end_turn"
DONE_STATUSES = ("completed", "failed")
SHELL_TOOLS = ("run_terminal_command", "run_terminal_cmd", "Shell")
# The tools that write files, in each of the CLI's toolsets (its own, Cursor's, Codex's and
# opencode's), and the arguments that name the file. A patch has no such argument.
DELETE_TOOL = "Delete"
EDIT_TOOLS = (
    *("search_replace", "hashline_edit", "write"),
    *("StrReplace", "Write", "EditNotebook", DELETE_TOOL),
    *("apply_patch", "edit"),
)
EDIT_KINDS = ("edit", "delete")  # what a call of a tool not named above says of itself
PATH_KEYS = ("file_path", "path", "target_notebook", "filePath")
ANSI = re.compile(r"\x1b\[[0-9;]*m")


def user_home() -> Path:
    """The user's own Grok home, as the CLI finds it."""
    named = os.environ.get(USER_HOME_ENV) or os.environ.get("GROK_HOME")
    return Path(named) if named else Path.home() / ".grok"


def toml_value(value: Any) -> str:
    """A string, a number, a boolean, or a list or table of them as TOML. JSON's string escapes
    are TOML's."""
    if isinstance(value, dict):
        pairs = ", ".join(f"{json.dumps(str(k))} = {toml_value(v)}" for k, v in value.items())
        return "{ " + pairs + " }" if pairs else "{}"
    if isinstance(value, list):
        return "[" + ", ".join(toml_value(item) for item in value) + "]"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    return json.dumps(str(value))


def turn_config(ctx: RunContext, user: Path, notes: list[str]) -> str:
    """The turn's `config.toml`: the user's own, with the `orch` server after it. The user's is
    left out, with a note, when it is not TOML or names an `orch` server itself."""
    try:
        text = (user / CONFIG_FILE).read_text(encoding="utf-8")
    except FileNotFoundError:
        text = ""
    except OSError as exc:
        notes.append(f"{user / CONFIG_FILE} is left out of this turn: {exc.strerror}")
        text = ""
    if text and ctx.mcp:
        try:
            servers = tomllib.loads(text).get("mcp_servers")
        except tomllib.TOMLDecodeError:
            notes.append(f"{user / CONFIG_FILE} is left out of this turn: it is not TOML")
            text = ""
        else:
            if isinstance(servers, dict) and kit.OWN_SERVER in servers:
                notes.append(
                    f"{user / CONFIG_FILE} is left out of this turn: it has an MCP server named"
                    f" `{kit.OWN_SERVER}`, the name of {config.PROJECT_NAME}'s own"
                )
                text = ""
    if not ctx.mcp:
        return text
    server = kit.own_server_entry(ctx.mcp)
    server["env"] = {**server["env"], USER_HOME_ENV: str(user)}
    table = [
        f"[mcp_servers.{kit.OWN_SERVER}]",
        f"command = {toml_value(server['command'])}",
        f"args = {toml_value(list(server['args']))}",
        f"env = {toml_value(server['env'])}",
        f"tool_timeout_sec = {OWN_SERVER_TIMEOUT_SECONDS}",
    ]
    return (text.rstrip("\n") + "\n\n" if text.strip() else "") + "\n".join(table) + "\n"


def link_home(home: Path, user: Path) -> None:
    """The agent's Grok home: a link to each entry of the user's but `config.toml`. Their
    `sessions` folder is made first, so the agent's sessions are the user's. An entry that is
    there already stays."""
    (user / SESSIONS).mkdir(parents=True, exist_ok=True)
    home.mkdir(mode=config.PRIVATE_DIR_MODE, parents=True, exist_ok=True)
    for entry in user.iterdir():
        link = home / entry.name
        if entry.name == CONFIG_FILE or link.is_symlink() or link.exists():
            continue
        link.symlink_to(entry.resolve(), target_is_directory=entry.is_dir())


def rule_path(path: str) -> str:
    """A folder as the path of a permission rule: everything under it. A `)` would end the
    rule, so it is escaped."""
    return path.rstrip("/").replace(")", r"\)") + "/**"


def allow_rules(ctx: RunContext) -> list[str]:
    """The default mode's allow rules: reads, shell commands, edits in the agent's worktree and
    the folders it may write, and the `orch` tools of the agent (all of them for a lead)."""
    rules = ["Read", "Grep"]
    if ctx.may != permissions.EDIT:
        rules.append("Bash")
    for folder in [ctx.agent.cwd, *ctx.writable_dirs]:
        rules += [f"Edit({rule_path(folder)})", f"Write({rule_path(folder)})"]
    if ctx.mcp:
        tools = ("*",) if ctx.lead else kit.MESSAGING_TOOLS
        rules += [f"MCPTool({kit.OWN_SERVER}__{tool})" for tool in tools]
    return rules


def request_model_list() -> str:
    """The output of `grok models`, asked outside any project. Raises OSError or
    subprocess.SubprocessError."""
    env = {**os.environ, "GROK_DISABLE_AUTOUPDATER": "1"}
    argv = [EXECUTABLE, "models"]
    code, out, err = kit.run_cli(argv, MODEL_LIST_TIMEOUT, env=env, cwd=config.private_dir())
    if code:
        raise subprocess.SubprocessError(f"exit {code}: {brief(err, 200)}")
    return out


def parse_model_list(output: str) -> list[tuple[str, str]]:
    """The models under `Available models:` in the output of `grok models`, as (id, name): a
    line's first word is the id, and what follows a ` - ` or stands in brackets its name. The
    CLI's documentation does not show the lines, so this takes either."""
    lines = [ANSI.sub("", line).strip() for line in output.splitlines()]
    heading = next((i for i, line in enumerate(lines) if line == "Available models:"), None)
    if heading is None:
        return []
    models = []
    for line in lines[heading + 1 :]:
        line = line.lstrip("-*• ").strip()
        if not line:
            continue
        model, _, rest = line.partition(" ")
        rest = re.sub(r"\((?:current|default)[^)]*\)", "", rest).strip(" -")
        name = rest.strip("()").strip() if rest else model
        models.append((model, name or model))
    return models


def _lookup_models() -> kit.Models:
    """The listed models; none when the CLI is missing or fails."""
    try:
        return parse_model_list(request_model_list()), None
    except OSError, subprocess.SubprocessError:
        return [], None


def quick_model(chat_model: str | None) -> str | None:
    """The model of a small question: the login decides which there are, and the CLI's
    documentation names none for all. Not out of the catalog: a title is asked for in a process of
    its own, which has none yet."""
    listed = {model for model, _ in _lookup_models()[0]}
    return next((model for model in QUICK_MODELS if model in listed), None)


class GrokProvider:
    name = "grok"
    efforts = ("none", "minimal", "low", "medium", "high", "xhigh", "max")  # a model may lack one
    label = "Grok Build"
    description = "Grok Build's coding agent CLI, run as grok --output-format streaming-json"
    executable = EXECUTABLE
    version_args = ("--version",)
    min_version = (2, 0)  # the legacy Grok CLI, which takes other options, is 0.x and 1.x
    login_args = None  # no command tells; logged_in looks for the login file and the key
    reports_cost = True
    role_prompt = "first_turn"
    limits = (
        "reports a cost only when xAI reports a complete one (an API key's turns): budgets do"
        " not count the others",
        "gets its role prompt and attribution only in the first turn",
        "cannot compact: Grok Build compacts on its own, and that is not reported",
        "does not report the context size",
        "asks for an answer schema in the prompt without enforcing it",
        f"takes no MCP servers added in {config.PROJECT_NAME} (`mcp:<name>`) yet, as Codex; the"
        " `orch` server it does",
        "of the loadout nothing applies: the user's Grok settings, rules, AGENTS.md files, MCP"
        " servers, plugins and hooks load as in the user's own sessions",
        "has no sandbox unless the user's settings turn one on",
        "does not run while a team's administrator has headless mode turned off",
    )
    reports_context = False
    carries_mcp_servers = False
    credit = kit.Credit("[Grok Build](https://grok.com/product/build)", kit.TRAILER_IF_ADDED)
    cache_effect = {"model": "restarts", "effort": "may restart"}
    config_env = ("GROK_HOME",)
    quick_turn = QuickTurn(quick_model, None, kit.ANSWER)

    model_vendor = "xai"
    # An empty list (the CLI missing, failing or logged out) is asked for again.
    catalog = kit.ModelCatalog(_lookup_models, retry_when=lambda models, note: not models)

    # What the last invocation asked for, which its stream needs: a structured answer, and
    # the session the turn runs in. One turn per runner process.
    _structured = False
    _session: str | None = None

    def models(self) -> list[tuple[str, str]]:
        """What `grok models` lists. Asked once per process; an empty answer is asked for
        again once it is kit.MODEL_LIST_RETRY_SECONDS old."""
        return self.catalog.models(self)

    @staticmethod
    def logged_in(output: str = "") -> bool | str | None:
        """Whether a login is there: the user's `auth.json` (a sign-in, of any kind) or
        XAI_API_KEY. Neither is read. `output` is empty: there is no status command."""
        return (user_home() / AUTH_FILE).exists() or bool(os.environ.get(KEY_VARIABLE))

    def invocation(self, ctx: RunContext) -> Invocation:
        agent = ctx.agent
        free = ctx.may == permissions.ALL_BUT_DENIED  # its deny rules still hold then
        permission = agent.permission or (ALWAYS_APPROVE if free else DEFAULT_PERMISSION)
        if permission not in (*PERMISSIONS, kit.ANSWER):
            raise ValueError(
                f"Grok Build takes the permission mode {' or '.join(PERMISSIONS)}, not"
                f" {permission!r}"
            )
        notes: list[str] = []
        config.private_dir()  # its mode, before anything is made in it
        own, user = config.agent_files_dir(agent.id), user_home()
        home = own / HOME_DIR
        link_home(home, user)
        prompt_file = own / PROMPT_FILE
        # --trust: a folder nobody has trusted, as a new worktree is, keeps its project
        # settings, AGENTS.md files and MCP servers to itself.
        argv = [EXECUTABLE, "--prompt-file", str(prompt_file), "--verbatim"]
        argv += ["--output-format", "streaming-json", "--trust", "--no-auto-update"]
        session = agent.session_id or str(uuid.uuid4())
        argv += ["--resume", session] if agent.session_id else ["--session-id", session]
        if permission == ALWAYS_APPROVE:
            argv += ["--always-approve"]
        else:
            argv += ["--permission-mode", "dontAsk"]
            for rule in allow_rules(ctx) if permission != kit.ANSWER else ():
                argv += ["--allow", rule]
        if permission == kit.ANSWER:
            argv.append("--no-subagents")
            for rule in ANSWER_DENIED:
                argv += ["--deny", rule]
        if ctx.may:
            for denied in ctx.denied:
                for form in permissions.forms(denied):
                    argv += ["--deny", f"Bash({form})"]
        if ctx.model:
            argv += ["--model", ctx.model]
        if ctx.effort:
            argv += ["--effort", ctx.effort]
        extra_argv, extra_env = wired(ctx.wirings)  # no capability has a Grok wiring yet
        prompt = kit.schema_in_prompt(kit.with_role_prefix(ctx), ctx.output_schema)
        if prompt.startswith("/"):  # it would be read as a command of the CLI
            prompt = f"\n{prompt}"
        self._structured, self._session = bool(ctx.output_schema), session
        return Invocation(
            argv=[*argv, *extra_argv],
            stdin="",
            env={
                **extra_env,
                "GROK_HOME": str(home),
                USER_HOME_ENV: str(user),
                "GROK_DISABLE_AUTOUPDATER": "1",
            },
            private_files={home / CONFIG_FILE: turn_config(ctx, user, notes), prompt_file: prompt},
            notes=notes,
        )

    @staticmethod
    def session_gone(agent: Agent) -> bool:
        """No folder `sessions/<folder>/<session id>` is left of the session, while other
        sessions have theirs with its `summary.json` (so they are where this looks)."""
        session = agent.session_id or ""
        if not re.fullmatch(r"[\w-]+", session):
            return False
        sessions = user_home() / SESSIONS
        try:
            return not any(sessions.glob(f"*/{session}")) and any(sessions.glob("*/*/summary.json"))
        except OSError:
            return False

    @staticmethod
    def failure(stderr: str) -> str | None:
        """Why a turn without a result or an error line failed: the end of its stderr."""
        return ANSI.sub("", stderr).strip()[-1500:] or None

    def stream(self) -> Stream:
        return Stream(structured=self._structured, session_id=self._session)

    def parse(self, line: str) -> list[Event]:
        return Stream().feed(line)

    def attach_command(self, agent: Agent) -> list[str]:
        return [EXECUTABLE, "--resume", agent.session_id or ""]


class Stream(kit.JsonLines):
    """The events of `grok --output-format streaming-json`: the text comes in pieces, which are
    put together up to the next tool call or the end. The last line is `end`, or `error` for
    a turn that failed. `session_id`: the turn's session, reported with its first line that is
    no error (a turn that fails at once may have made none)."""

    def __init__(self, structured: bool = False, session_id: str | None = None) -> None:
        self.structured = structured
        self.session_id = session_id
        self.pieces: list[str] = []
        self.last_text = ""
        self.calls: dict[Any, dict] = {}  # id -> what was reported of a call that has not ended

    def said(self) -> list[Event]:
        """The text put together so far, as one event."""
        text, self.pieces = "".join(self.pieces), []
        if not text.strip():
            return []
        self.last_text = text
        return [Event("text", text)]

    def finish(self, exit_code: int | None) -> list[Event]:
        return self.said()

    def on_json(self, data: dict) -> list[Event]:
        kind = data.get("type")
        events = []
        if self.session_id and kind != "error":
            events.append(Event("session", session_id=self.session_id))
            self.session_id = None
        if kind == "text":
            if isinstance(data.get("data"), str):
                self.pieces.append(data["data"])
        elif kind == "tool_call":
            events += [*self.said(), *self._call(data)]
        elif kind == "tool_call_update":
            events += self._update(data)
        elif kind == "plan":  # the agent's whole todo list, after each change
            events += kit.checklist(data.get("entries"))
        elif kind == "error":
            events += [*self.said(), Event("error", brief(data.get("message") or data, 2000))]
        elif kind == "end":
            events += [*self.said(), self._result(data)]
        elif kind == "max_turns_reached" or str(kind).startswith("auto_compact"):
            events.append(Event("info", str(kind).replace("_", " ")))
        return events

    def _call(self, data: dict) -> list[Event]:
        name = str(data.get("toolName") or data.get("title") or "tool")
        args = data.get("rawInput")
        args = args if args is not None else {}
        call = ToolCall(name, args, data.get("toolCallId"))
        events = [Event("tool", f"{name} {brief(args)}", call=call)]
        if data.get("status") in DONE_STATUSES:  # a call that came done
            events += self._done(data)
        elif data.get("toolCallId"):
            self.calls[data["toolCallId"]] = data
        return events

    def _update(self, data: dict) -> list[Event]:
        """A change to a call: what it does not report, or reports empty, is as it was."""
        call_id = data.get("toolCallId")
        call = {**self.calls.get(call_id, {}), **{key: val for key, val in data.items() if val}}
        if data.get("status") in DONE_STATUSES:
            self.calls.pop(call_id, None)
            call["rawOutput"] = data.get("rawOutput")  # 0 and "" are outputs too
            return self._done(call)
        if call_id:
            self.calls[call_id] = call
        return []

    @staticmethod
    def _done(data: dict) -> list[Event]:
        """A call's end, with its output: `rawOutput`, else the texts of its `content`."""
        status, call_id = data.get("status"), data.get("toolCallId")
        if status not in DONE_STATUSES or not call_id:
            return []
        output = data.get("rawOutput")
        if output is None:
            output = list(texts(data.get("content"))) or None
            output = "\n".join(output) if output else None
        done = ToolCall(id=call_id, output=tool_output(output), ok=status == "completed")
        if data.get("toolName") in SHELL_TOOLS:
            raw = data.get("rawOutput")
            code = raw.get("exit_code") if isinstance(raw, dict) else None
            if isinstance(code, int):
                done.ok, done.exit_code = done.ok and code == 0, code
            elif done.ok:  # it ran, or was left running: how it ended is not told
                done.ok = None
        elif done.ok:
            done.edits = file_edits(data)
        if status == "completed":
            return [Event(TOOL_DONE, call=done)]
        return [Event("tool_result", "error: " + brief(done.output or "failed"), call=done)]

    def _result(self, data: dict) -> Event:
        stop, error = data.get("stopReason"), data.get("error")
        failed = stop != ANSWERED or bool(error)
        text = str(error or f"the turn ended: {stop}") if failed else self.last_text
        usage = self._usage(data)
        return Event(
            "result",
            text,
            is_error=failed,
            cost_usd=usage.cost_usd if usage else None,
            structured=kit.extract_json(text) if self.structured and not failed else None,
            usage=usage,
        )

    @staticmethod
    def _usage(data: dict) -> Usage | None:
        """The tokens of every turn this process ran, and their cost when xAI reported all of
        it. `input_tokens` leaves the cached part out. The model is the one with the most
        output."""
        used = data.get("usage")
        if not isinstance(used, dict) or not used:
            return None
        cost = data.get("total_cost_usd")
        models = data.get("modelUsage")
        models = models if isinstance(models, dict) else {}
        by_output = {
            name: int(each.get("outputTokens") or 0)
            for name, each in models.items()
            if isinstance(each, dict)
        }
        return Usage(
            input_tokens=int(used.get("input_tokens") or 0),
            output_tokens=int(used.get("output_tokens") or 0),
            cache_read_tokens=int(used.get("cache_read_input_tokens") or 0),
            cache_creation_tokens=int(used.get("cache_creation_input_tokens") or 0),
            cost_usd=cost if isinstance(cost, int | float) else None,
            model=max(by_output, key=by_output.__getitem__) if by_output else None,
        )


def file_edits(call: dict) -> list[FileEdit]:
    """The files that a call which succeeded wrote, without their diffs: the one its arguments
    name, else those of its diffs and locations. Whether a diff's texts are the whole file's is
    not documented, so they are not used."""
    name, kind, given = call.get("toolName"), call.get("kind"), call.get("rawInput")
    if name not in EDIT_TOOLS and kind not in EDIT_KINDS:
        return []
    named = [given.get(key) for key in PATH_KEYS] if isinstance(given, dict) else []
    paths = [path for path in named if path and isinstance(path, str)][:1]
    if not paths:
        reported = [call.get("content"), call.get("locations")]
        blocks = [each for found in reported if isinstance(found, list) for each in found]
        found = [each.get("path") for each in blocks if isinstance(each, dict)]
        paths = list(dict.fromkeys(path for path in found if path and isinstance(path, str)))
    change = "delete" if name == DELETE_TOOL or kind == "delete" else None
    return [FileEdit(path, change) for path in paths]


def texts(content: Any) -> Iterable[str]:
    """The texts of an ACP tool call's `content`: `{"type": "content", "content": {"text"}}`
    blocks, or blocks with a `text` of their own."""
    for block in content if isinstance(content, list) else ():
        if not isinstance(block, dict):
            continue
        inner = block.get("content")
        text = inner.get("text") if isinstance(inner, dict) else block.get("text")
        if isinstance(text, str):
            yield text
