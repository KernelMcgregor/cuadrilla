"""Factory Droid's CLI in headless mode: `droid exec -f <file> -o stream-json`.

The prompt is a private file (`-f`), and the role prompt another one, appended to Droid's own
system prompt in every turn (`--append-system-prompt-file`). A later turn continues the session
(`-s <id>`) that the stream named.

What the agent may do is Droid's autonomy level (`--auto`): `low` edits files, `medium` also runs
builds, tests, commits and pushes, `high` nearly everything. The deny list goes in as Droid's
`block` rules (`permissionRules` of a `--settings` file), which hold at every level. A rule is
a prefix of the command's words with no wildcard, so only the patterns of the deny list whose
one `*` ends them can become one (`sudo *`, `git push --force *`, ...). The others (`git push *
--force *`, `rm * /`) cannot, and `--auto high` allows forced pushes, so Autopilot keeps
`medium` (ADR 0028). A command the owner allowed in the chat is an `allow` rule: its words and
whatever follows them.

`droid exec` stops at an action above its level: it prints "Exec ended early: insufficient
permission" on stderr and exits non-zero. The stream ends with the call it stopped at, which then
becomes the question in the Inbox (approvals.py).

Droid takes MCP servers from `mcp.json` in its home (`~/.factory`) and in the project only. So
each agent has a Factory home of its own (FACTORY_HOME_OVERRIDE, in config.agent_files_dir), as
each Grok Build agent has a Grok home: `mcp.json` is the user's with the `orch` server added,
written for the turn and removed with it, and everything else is a link to the user's own, so
the login, the settings and the sessions are the user's.

The flags and the autonomy levels were read from docs.factory.com. The names of the stream's
events are the documentation's (`system`, `message`, `tool_call`, `tool_result`, `completion`),
but their fields are not documented. They, the refusal's words and FACTORY_HOME_OVERRIDE were
read from the published binary 1.42.0. None of this has been seen in a signed-in turn.
"""

from __future__ import annotations

import json
import os
import re
import shlex
from collections.abc import Iterable
from pathlib import Path
from typing import Any

from .. import config, permissions
from . import kit
from .base import (
    ASK,
    STDERR_FILE,
    TOOL_DONE,
    Agent,
    Ask,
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

EXECUTABLE = "droid"
LOW, MEDIUM, HIGH = "low", "medium", "high"
PERMISSIONS = (LOW, MEDIUM, HIGH)  # the autonomy levels `--permission` takes
DEFAULT_PERMISSION = MEDIUM  # a turn that is no agent's, without a level
LEVELS = {
    permissions.EDIT: LOW,
    permissions.SAFE_COMMANDS: MEDIUM,
    permissions.ALL_BUT_DENIED: MEDIUM,  # the deny list cannot all be blocked (see above)
}
# An hour in milliseconds, as for the other providers: the longest wait of the `orch` tools
# (mcp_server.MAX_WAIT_SECONDS) fits in it.
OWN_SERVER_TIMEOUT_MS = 3_600_000

HOME_DIR = "factory-home"
MCP_FILE = "mcp.json"
PROMPT_FILE = "prompt.md"
ROLE_FILE = "role.md"
SETTINGS_FILE = "settings.json"
SESSIONS = "sessions"
# The user's own Factory home, for what a turn starts (a lead's sub-agents): there
# FACTORY_HOME_OVERRIDE names the agent's.
HOME_ENV = "FACTORY_HOME_OVERRIDE"
USER_HOME_ENV = "ORCH_DROID_USER_HOME"
KEY_VARIABLE = "FACTORY_API_KEY"
# How `droid exec` says that it stopped at an action above its level (on stderr).
REFUSALS = ("insufficient permission", "requires higher autonomy")
SHELL_TOOL = "Execute"
EDIT_TOOLS = ("Edit", "MultiEdit", "Create", "ApplyPatch")
PATH_KEYS = ("file_path", "path", "filePath")
ANSI = re.compile(r"\x1b\[[0-9;]*m")

# Models worth offering (docs.factory.com/models); any other id is still accepted.
MODELS = (
    ("claude-opus-5-5", "Claude Opus 5.5", "anthropic"),
    ("claude-sonnet-5-5", "Claude Sonnet 5.5", "anthropic"),
    ("claude-haiku-5-5", "Claude Haiku 5.5", "anthropic"),
    ("gpt-5.5", "GPT-5.5", "openai"),
    ("gemini-3.1-pro-preview", "Gemini 3.1 Pro", "google"),
    ("grok-4.7", "Grok 4.7", "xai"),
    ("glm-5.4", "GLM-5.4", "zhipu"),
    ("kimi-k3", "Kimi K3", "moonshot"),
)


def user_home() -> Path:
    """The user's own Factory home, as the CLI finds it."""
    named = os.environ.get(USER_HOME_ENV) or os.environ.get(HOME_ENV)
    return Path(named) if named else Path.home() / ".factory"


def link_home(home: Path, user: Path) -> None:
    """The agent's Factory home: a link to each entry of the user's but `mcp.json`. Their
    `sessions` folder is made first, so the agent's sessions are the user's. An entry that is
    there already stays."""
    (user / SESSIONS).mkdir(parents=True, exist_ok=True)
    home.mkdir(mode=config.PRIVATE_DIR_MODE, parents=True, exist_ok=True)
    for entry in user.iterdir():
        link = home / entry.name
        if entry.name == MCP_FILE or link.is_symlink() or link.exists():
            continue
        link.symlink_to(entry.resolve(), target_is_directory=entry.is_dir())


def turn_mcp(ctx: RunContext, user: Path, notes: list[str]) -> str:
    """The turn's `mcp.json`: the user's own servers, with the `orch` server beside them. The
    user's are left out, with a note, when the file is not a JSON object or names an `orch`
    server itself."""
    try:
        text = (user / MCP_FILE).read_text(encoding="utf-8")
    except FileNotFoundError:
        text = ""
    except OSError as exc:
        notes.append(f"{user / MCP_FILE} is left out of this turn: {exc.strerror}")
        text = ""
    servers: dict[str, Any] = {}
    if text.strip():
        try:
            found = json.loads(text)
        except json.JSONDecodeError:
            found = None
        listed = found.get("mcpServers", {}) if isinstance(found, dict) else None
        if not isinstance(listed, dict):
            notes.append(f"{user / MCP_FILE} is left out of this turn: it is not a JSON object")
        elif ctx.mcp and kit.OWN_SERVER in listed:
            notes.append(
                f"{user / MCP_FILE} is left out of this turn: it has an MCP server named"
                f" `{kit.OWN_SERVER}`, the name of {config.PROJECT_NAME}'s own"
            )
        else:
            servers = dict(listed)
    if ctx.mcp:
        server = kit.own_server_entry(ctx.mcp)
        server["env"] = {**server["env"], USER_HOME_ENV: str(user)}
        servers[kit.OWN_SERVER] = {"type": "stdio", **server, "timeout": OWN_SERVER_TIMEOUT_MS}
    return json.dumps({"mcpServers": servers}, indent=2)


def prefix(pattern: str) -> list[str] | None:
    """A pattern of the deny list as the words a Droid rule's command starts with; None for one
    with a `*` before its end, which no prefix can say."""
    bare = pattern.removesuffix(" *")
    return None if "*" in bare else bare.split()


REASONS = {"block": "the deny list", "allow": "allowed by the owner in this chat"}


def rule(decision: str, words: list[str], number: int) -> dict[str, Any]:
    """A Droid permission rule for the commands that start with these words."""
    example = shlex.join(words)
    return {
        "id": f"{config.CLI_NAME}-{decision}-{number}",
        "decision": decision,
        "match": {"prefix": words},
        "reason": f"{config.PROJECT_NAME}: {REASONS[decision]}",
        "tests": {"match": [example], "noMatch": []},
    }


def turn_rules(ctx: RunContext) -> list[dict[str, Any]]:
    """The turn's rules: the deny list as far as prefixes reach, and the commands the owner
    allowed in the chat."""
    blocked = [found for each in ctx.denied if (found := prefix(each))]
    allowed = []
    for command in ctx.allowed_commands:
        try:
            words = shlex.split(command)
        except ValueError:  # an unclosed quote: no rule can say it
            continue
        if words:
            allowed.append(words)
    rules = [rule("block", words, n) for n, words in enumerate(blocked, 1)]
    return rules + [rule("allow", words, n) for n, words in enumerate(allowed, 1)]


class DroidProvider:
    name = "droid"
    efforts = ("off", "none", "minimal", "low", "medium", "high", "xhigh", "max", "dynamic")
    label = "Factory Droid"
    description = "Factory's Droid coding agent CLI, run as droid exec -o stream-json"
    executable = EXECUTABLE
    version_args = ("--version",)
    login_args = None  # no command tells; logged_in looks for the key
    reports_cost = False
    role_prompt = "every_turn"
    limits = (
        "reports Factory credits, not a cost: budgets do not count its turns",
        "cannot compact: Droid compacts on its own, and that is not reported",
        "does not report the context size",
        "asks for an answer schema in the prompt without enforcing it",
        f"takes no MCP servers added in {config.PROJECT_NAME} (`mcp:<name>`) yet, as Codex; the"
        " `orch` server it does",
        "of the loadout nothing applies: the user's Droid settings, AGENTS.md files, MCP"
        " servers, skills and hooks load as in the user's own sessions",
        "stays at autonomy `medium` on Autopilot: its rules cannot block all of the deny list",
        "has no sandbox unless the user's settings turn one on",
    )
    reports_context = False
    carries_mcp_servers = False
    credit = kit.Credit("[Factory Droid](https://factory.ai)", kit.TRAILER_IF_ADDED)
    cache_effect = {"model": "restarts", "effort": "may restart"}
    config_env = (HOME_ENV,)
    quick_turn = QuickTurn("claude-haiku-5-5", "low", kit.ANSWER)

    # What the last invocation asked for, which its stream needs: a structured answer, and
    # where the CLI's stderr goes. One turn per runner process.
    _structured = False
    _stderr: Path | None = None

    def models(self) -> list[tuple[str, str, str]]:
        return list(MODELS)

    @staticmethod
    def logged_in(output: str = "") -> bool | str | None:
        """FACTORY_API_KEY is set (not read); a sign-in may be in the keychain, which is not
        looked at."""
        if os.environ.get(KEY_VARIABLE):
            return True
        return f"no {KEY_VARIABLE}; a `droid` sign-in is not checked"

    def invocation(self, ctx: RunContext) -> Invocation:
        agent = ctx.agent
        level = agent.permission or LEVELS.get(ctx.may or "", DEFAULT_PERMISSION)
        if level not in (*PERMISSIONS, kit.ANSWER):
            raise ValueError(
                f"Factory Droid takes the autonomy level {', '.join(PERMISSIONS)}, not {level!r}"
            )
        notes: list[str] = []
        config.private_dir()  # its mode, before anything is made in it
        own, user = config.agent_files_dir(agent.id), user_home()
        home = own / HOME_DIR
        link_home(home, user)
        prompt_file, role_file = own / PROMPT_FILE, own / ROLE_FILE
        argv = [EXECUTABLE, "exec", "-f", str(prompt_file), "-o", "stream-json"]
        argv += ["--cwd", agent.cwd]
        if level != kit.ANSWER:  # without a level, Droid only reads
            argv += ["--auto", level]
        if agent.session_id:
            argv += ["-s", agent.session_id]
        files = {home / MCP_FILE: turn_mcp(ctx, user, notes)}
        if ctx.system_prompt:
            argv += ["--append-system-prompt-file", str(role_file)]
            files[role_file] = ctx.system_prompt
        settings: dict[str, Any] = {}
        if ctx.may:
            settings["permissionRules"] = {"version": 1, "rules": turn_rules(ctx)}
        if not ctx.attribution:
            settings["includeCoAuthoredByDroid"] = False
        if settings:
            argv += ["--settings", str(own / SETTINGS_FILE)]
            files[own / SETTINGS_FILE] = json.dumps(settings, indent=2)
        if ctx.model:
            argv += ["-m", ctx.model]
        if ctx.effort:
            argv += ["-r", ctx.effort]
        extra_argv, extra_env = wired(ctx.wirings)  # no capability has a Droid wiring yet
        prompt = kit.schema_in_prompt(ctx.prompt, ctx.output_schema)
        if prompt.startswith("/"):  # it would be read as a command of the CLI
            prompt = f"\n{prompt}"
        files[prompt_file] = prompt
        self._structured, self._stderr = bool(ctx.output_schema), ctx.scratch / STDERR_FILE
        return Invocation(
            argv=[*argv, *extra_argv],
            stdin="",
            env={
                **extra_env,
                HOME_ENV: str(home),
                USER_HOME_ENV: str(user),
                "FACTORY_DROID_AUTO_UPDATE_ENABLED": "false",
            },
            private_files=files,
            notes=notes,
        )

    @staticmethod
    def failure(stderr: str) -> str | None:
        """Why a turn without a result failed: the end of its stderr."""
        return ANSI.sub("", stderr).strip()[-1500:] or None

    def stream(self) -> Stream:
        return Stream(structured=self._structured, stderr=self._stderr)

    def parse(self, line: str) -> list[Event]:
        return Stream().feed(line)

    def attach_command(self, agent: Agent) -> list[str]:
        return [EXECUTABLE, "--resume", agent.session_id or ""]


class Stream(kit.JsonLines):
    """The events of `droid exec -o stream-json`: `system` as the session starts, `message`s,
    `tool_call`s and their `tool_result`s, and `completion` at the end (`result` is read too).
    The session is named by `session_id` in each line. `stderr`: the CLI's stderr, read when it
    ends without an answer, for the words of a refusal."""

    def __init__(self, structured: bool = False, stderr: Path | None = None) -> None:
        self.structured = structured
        self.stderr = stderr
        self.session_id: str | None = None
        self.last_text = ""
        self.calls: dict[Any, ToolCall] = {}  # id -> a call that has no result yet
        self.answered = False
        self.asked = False

    def on_json(self, data: dict) -> list[Event]:
        kind = data.get("type")
        events = self._session(data)
        if kind == "message" and data.get("role") == "assistant":
            text = data.get("text")
            if isinstance(text, str) and text.strip():
                self.last_text = text
                events.append(Event("text", text))
        elif kind == "tool_call":
            events += self._call(data)
        elif kind == "tool_result":
            events += self._done(data)
        elif kind in ("completion", "result"):
            events += self._result(data)
        elif kind == "error":
            message = str(data.get("message") or data.get("error") or data)
            events += self._refused(message) or [Event("error", brief(message, 2000))]
        return events

    def finish(self, exit_code: int | None) -> list[Event]:
        """A turn that ended without an answer may have stopped at an action above its level:
        its stderr says so."""
        if self.answered or not exit_code or self.stderr is None:
            return []
        try:
            said = self.stderr.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return []
        return self._refused(said)

    def _session(self, data: dict) -> list[Event]:
        found = data.get("session_id") or data.get("sessionId")
        if not isinstance(found, str) or not found or found == self.session_id:
            return []
        self.session_id = found
        model = data.get("model") if data.get("type") == "system" else None
        return [Event("session", session_id=found, model=model if isinstance(model, str) else None)]

    def _refused(self, said: str) -> list[Event]:
        """The question for the call the turn stopped at, if it stopped for want of autonomy."""
        if self.asked or not any(words in said.lower() for words in REFUSALS) or not self.calls:
            return []
        self.asked = True
        call = list(self.calls.values())[-1]
        return [Event(ASK, ask=Ask.of(call.name or "tool", call.input))]

    def _call(self, data: dict) -> list[Event]:
        name = str(data.get("toolName") or data.get("name") or "tool")
        args = data.get("parameters", data.get("input"))
        args = args if args is not None else {}
        call_id = data.get("toolId") or data.get("id")
        call = ToolCall(name, args, call_id)
        if call_id:
            self.calls[call_id] = call
        return [Event("tool", f"{name} {brief(args)}", call=call)]

    def _done(self, data: dict) -> list[Event]:
        call_id = data.get("toolId") or data.get("id")
        asked = self.calls.pop(call_id, None)
        output = tool_output(data.get("value", data.get("content")))
        failed = bool(data.get("isError") or data.get("is_error"))
        done = ToolCall(id=call_id, output=output, ok=not failed)
        if asked and asked.name == SHELL_TOOL and not failed:
            done.ok = None  # it ran: how it ended is not told
        elif asked and not failed:
            done.edits = file_edits(asked)
        if failed:
            return [Event("tool_result", "error: " + brief(output or "failed"), call=done)]
        return [Event(TOOL_DONE, call=done)]

    def _result(self, data: dict) -> list[Event]:
        self.answered = True
        failed = bool(data.get("is_error") or data.get("isError")) or data.get("subtype") not in (
            None,
            "success",
        )
        text = data.get("finalText", data.get("result"))
        text = text if isinstance(text, str) else self.last_text
        if failed and not text:
            text = f"the turn ended: {data.get('subtype') or 'error'}"
        usage = usage_of(data.get("usage"))
        return [
            Event(
                "result",
                text,
                is_error=failed,
                structured=kit.extract_json(text) if self.structured and not failed else None,
                usage=usage,
            )
        ]


def usage_of(used: Any) -> Usage | None:
    """The turn's tokens, in the CLI's own terms; Factory credits are no cost in dollars."""
    if not isinstance(used, dict) or not used:
        return None
    return Usage(
        input_tokens=int(used.get("input_tokens") or 0),
        output_tokens=int(used.get("output_tokens") or 0),
        cache_read_tokens=int(used.get("cache_read_input_tokens") or 0),
        cache_creation_tokens=int(used.get("cache_creation_input_tokens") or 0),
    )


def file_edits(call: ToolCall) -> list[FileEdit]:
    """The file that a call of an edit tool wrote, from its arguments; the diff is made from the
    file itself."""
    if call.name not in EDIT_TOOLS or not isinstance(call.input, dict):
        return []
    named: Iterable[Any] = (call.input.get(key) for key in PATH_KEYS)
    return [FileEdit(path) for path in named if path and isinstance(path, str)][:1]
