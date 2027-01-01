"""Google's Gemini CLI in headless mode: `gemini --output-format stream-json`.

The prompt goes to stdin. Without a terminal the CLI is headless with or without `-p`, whose
value it would add after stdin; so nothing of the prompt is in the process list.

What a turn adds to the user's setup is in one private settings file, written for the turn and
named by GEMINI_CLI_SYSTEM_DEFAULTS_PATH: the lowest layer of the CLI's settings, below the
user's and the project's. The user's `~/.gemini` (login, settings, sessions) is used as it is.
The file starts from the machine's own system defaults and has:

- `mcpServers`: the `orch` MCP server, `trust`ed, because headless mode denies a tool call that
  would ask for approval.
- `policyPaths`: in the `default` permission mode, a policy that allows shell commands
  (`--approval-mode auto_edit` allows edits only). It has the lowest priority of the user's
  tier, so the user's own rules win over it. `--policy` is not used: it replaces the user's.

The facts about the CLI were read from the published package 0.74.1 (its documentation and
bundled source), not observed in a run.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

from .. import config, permissions
from . import kit
from .base import (
    ASK,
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

EXECUTABLE = "gemini"
DEFAULT_PERMISSION = "default"
# Permission mode -> the CLI's approval mode.
APPROVAL_MODES = {DEFAULT_PERMISSION: "auto_edit", "yolo": "yolo"}
ANSWER_MODE = "default"  # of kit.ANSWER, with NO_TOOLS_POLICY
MODEL_LIST_TIMEOUT = 15
# An hour, as Codex's and opencode's; the CLI's default of 10 minutes is shorter than the
# longest wait of the `orch` tools (mcp_server.MAX_WAIT_SECONDS).
OWN_SERVER_TIMEOUT_MS = 3_600_000

FILES_DIR = "gemini"
DEFAULTS_ENV = "GEMINI_CLI_SYSTEM_DEFAULTS_PATH"
# The machine's own system defaults, for what a turn starts (a lead's sub-agents): there
# DEFAULTS_ENV names the turn's.
MACHINE_DEFAULTS_ENV = "ORCH_GEMINI_MACHINE_DEFAULTS"
# Set by the CLI for its shell commands; a CLI that finds one refuses a prompt on stdin.
NESTED_ENV = ("GEMINI_CLI_IN_SHELL", "GEMINI_CLI_NESTED_SESSION")
SHELL_POLICY = """\
[[rule]]
toolName = ["run_shell_command", "activate_skill"]
decision = "allow"
priority = 0
modes = ["autoEdit"]
allowRedirection = true
allowCommandSubstitution = true
"""
# For a small question (kit.ANSWER): a tool denied whatever its arguments is not offered at all.
NO_TOOLS_POLICY = """\
[[rule]]
toolName = "*"
decision = "deny"
priority = 999
"""
# How a tool fails that would ask, in headless mode (packages/core/src/scheduler/policy.ts).
WOULD_ASK = "requires user confirmation, which is not supported in non-interactive mode"

# Its todo tool, with the whole list in every call. 0.74.1 offers it to Gemini 2 models only.
TODO_TOOL = "write_todos"
SHELL_TOOL = "run_shell_command"
# What the CLI shows for a command that failed without any output.
SHELL_FAILED = ("Command exited with code", "Command terminated by signal", "Command failed:")
EXIT_CODE = re.compile(r"Command exited with code:? (\d+)")
EDIT_TOOLS = ("replace", "write_file")  # each with the path as `file_path`
# How the CLI answers `--resume` when it has no such session (exit 42, only on stderr).
LOST_SESSION = ("invalid session identifier", "no previous sessions found for this project")

GOOGLE_LOGIN = "oauth-personal"
GOOGLE_LOGIN_NOTE = (
    "set to sign in with Google, which works only with a Gemini Code Assist licence"
    " (free, AI Pro and AI Ultra accounts were moved to Antigravity CLI)"
)


def shell_rule(expression: str, decision: str, priority: int) -> str:
    """A policy rule for the commands the expression matches, in every approval mode."""
    lines = ["[[rule]]", f"commandRegex = {json.dumps(expression)}", f'decision = "{decision}"']
    lines.append(f"priority = {priority}")
    if decision == "allow":
        lines += ["allowRedirection = true", "allowCommandSubstitution = true"]
    return "\n".join(lines) + "\n"


def turn_policy(ctx: RunContext, permission: str) -> str:
    """The turn's policy: shell commands, unless the agent may only edit, or else those the owner
    allowed in the chat; and the deny list, above the user's own rules. The user's tier is over
    the CLI's own rules, so the deny list holds in `yolo` mode too."""
    if permission == kit.ANSWER:
        return NO_TOOLS_POLICY
    rules = []
    if permission == DEFAULT_PERMISSION and (ctx.may != permissions.EDIT or ctx.agent.permission):
        rules.append(SHELL_POLICY)
    elif permission == DEFAULT_PERMISSION:
        allowed = dict.fromkeys(p for each in ctx.allowed_commands for p in permissions.parts(each))
        rules += [shell_rule(permissions.json_literal(each), "allow", 0) for each in allowed]
    if ctx.may:
        denied = (permissions.json_expression(each) for each in ctx.denied)
        rules += [shell_rule(each, "deny", 999) for each in denied]
    return "\n".join(rules)


def user_dir() -> Path:
    """The user's `.gemini` folder, as the CLI finds it."""
    return Path(os.environ.get("GEMINI_CLI_HOME") or Path.home()) / ".gemini"


def machine_defaults() -> Path:
    """The machine's own system defaults file, as the CLI finds it; it need not exist."""
    named = os.environ.get(MACHINE_DEFAULTS_ENV) or os.environ.get(DEFAULTS_ENV)
    if named:
        return Path(named)
    system = os.environ.get("GEMINI_CLI_SYSTEM_SETTINGS_PATH")
    if system:
        return Path(system).parent / "system-defaults.json"
    mac = sys.platform == "darwin"
    folder = "/Library/Application Support/GeminiCli" if mac else "/etc/gemini-cli"
    return Path(folder) / "system-defaults.json"


def read_settings(path: Path) -> dict[str, Any] | None:
    """A settings file; empty when there is none, None when it cannot be read (the CLI also
    takes comments in it, which this does not)."""
    try:
        settings = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    except OSError, ValueError:
        return None
    return settings if isinstance(settings, dict) else None


def turn_settings(ctx: RunContext, policy: Path | None, notes: list[str]) -> dict[str, Any]:
    """The turn's system defaults: the machine's own, the `orch` server and `policy`."""
    machine = machine_defaults()
    settings = read_settings(machine)
    if settings is None:
        notes.append(f"{machine} is left out of this turn: it is not plain JSON")
        settings = {}
    if ctx.mcp:
        server = kit.own_server_entry(ctx.mcp)
        server["env"] = {**server["env"], MACHINE_DEFAULTS_ENV: str(machine)}
        server |= {"trust": True, "timeout": OWN_SERVER_TIMEOUT_MS}
        if not ctx.lead:
            server["includeTools"] = list(kit.MESSAGING_TOOLS)
        servers = settings.get("mcpServers")
        servers = servers if isinstance(servers, dict) else {}
        settings["mcpServers"] = {**servers, kit.OWN_SERVER: server}
    if policy:
        paths = settings.get("policyPaths")
        paths = list(paths) if isinstance(paths, list) else []
        # Any path here takes the place of the user's own policies folder, unless they had
        # replaced it themselves.
        own = user_dir() / "policies"
        user = read_settings(user_dir() / "settings.json") or {}
        if not paths and not user.get("policyPaths") and own.is_dir():
            paths.append(str(own))
        settings["policyPaths"] = [*paths, str(policy)]
    return settings


def request_model_list() -> str:
    """The output of `gemini models --output-format json`, asked outside any project. Raises
    OSError or subprocess.SubprocessError."""
    argv = [EXECUTABLE, "models", "--output-format", "json"]
    env = {**os.environ, "NO_BROWSER": "true"}
    code, out, err = kit.run_cli(argv, MODEL_LIST_TIMEOUT, env=env, cwd=config.private_dir())
    if code:
        raise subprocess.SubprocessError(f"exit {code}: {brief(err, 200)}")
    return out


def parse_model_list(output: str) -> list[tuple[str, str]]:
    """The models of `gemini models --output-format json` as (id, name); none when it is
    something else."""
    try:
        listed = json.loads(output)
    except ValueError:
        return []
    entries = [entry for entry in listed if isinstance(entry, dict)] if listed else []
    return [(e["id"], str(e.get("name") or e["id"])) for e in entries if e.get("id")]


def _lookup_models() -> kit.Models:
    """The listed models; none when the CLI is missing or fails."""
    try:
        return parse_model_list(request_model_list()), None
    except OSError, subprocess.SubprocessError:
        return [], None


class GeminiProvider:
    name = "gemini"
    efforts = ()  # the CLI has no option for it
    label = "Gemini CLI"
    description = "Google's coding agent CLI, run as gemini --output-format stream-json"
    executable = EXECUTABLE
    version_args = ("--version",)
    min_version = (0, 74)  # the version this was written from
    login_args = None  # no command tells; logged_in reads the settings instead
    reports_cost = False
    role_prompt = "first_turn"
    limits = (
        "works only with a Gemini Code Assist licence or a paid Gemini API or Vertex AI key",
        "reports no cost: budgets do not count its turns",
        "takes no effort",
        "gets its role prompt and attribution only in the first turn",
        "cannot compact: Gemini CLI compresses on its own, and that is not reported",
        "does not report the context size",
        "asks for an answer schema in the prompt without enforcing it",
        f"takes no MCP servers added in {config.PROJECT_NAME} (`mcp:<name>`) yet, as Codex; the"
        " `orch` server it does",
        "of the loadout nothing applies: the user's Gemini settings, GEMINI.md files, MCP"
        " servers, extensions and hooks load as in the user's own sessions",
        "has no sandbox unless the user's settings turn one on",
        "attaches the file that an `@name` in a prompt matches in the worktree",
        "does not tell a shell command that failed from one that succeeded",
    )
    reports_context = False
    carries_mcp_servers = False
    credit = kit.Credit("[Gemini CLI](https://geminicli.com)", kit.TRAILER_IF_ADDED)
    cache_effect = {"model": "restarts", "effort": "keeps"}
    config_env = ("GEMINI_CLI_HOME",)
    # The CLI's own name for the Flash-Lite model it has at the time.
    quick_turn = QuickTurn("flash-lite", None, kit.ANSWER)

    model_vendor = "google"
    # An empty list (the CLI missing or failing) is asked for again.
    catalog = kit.ModelCatalog(_lookup_models, retry_when=lambda models, note: not models)

    # Whether the last invocation asked for a structured answer: its stream reads one then.
    # One turn per runner process.
    _structured = False

    def models(self) -> list[tuple[str, str]]:
        """What `gemini models` lists. Asked once per process, and again after a refresh
        (catalog.forget) or once an empty answer is kit.MODEL_LIST_RETRY_SECONDS old."""
        return self.catalog.models(self)

    @staticmethod
    def logged_in(output: str = "") -> bool | str | None:
        """The login as the user's settings and the environment name it, in the CLI's own
        order. No secret is read: a key that may be in the keychain or in a `.env` file of the
        home gives None (not checked). `output` is empty: there is no login command."""
        env = os.environ
        settings = read_settings(user_dir() / "settings.json")
        if settings is None:
            return None
        found: Any = settings
        for key in ("security", "auth", "selectedType"):
            found = found.get(key) if isinstance(found, dict) else None
        if found is None:
            if env.get("GOOGLE_GENAI_USE_GCA") == "true":
                found = GOOGLE_LOGIN
            elif env.get("GOOGLE_GENAI_USE_VERTEXAI") == "true":
                found = "vertex-ai"
            elif env.get("GOOGLE_GEMINI_BASE_URL"):
                found = "gateway"
            elif env.get("GEMINI_API_KEY"):
                found = "gemini-api-key"
        if found == GOOGLE_LOGIN:
            return GOOGLE_LOGIN_NOTE
        project = env.get("GOOGLE_CLOUD_PROJECT") or env.get("GOOGLE_CLOUD_PROJECT_ID")
        vertex = (project and env.get("GOOGLE_CLOUD_LOCATION")) or env.get("GOOGLE_API_KEY")
        if (found == "gemini-api-key" and env.get("GEMINI_API_KEY")) or (
            found == "vertex-ai" and vertex
        ):
            return True
        dotenv = any(path.exists() for path in (user_dir() / ".env", Path.home() / ".env"))
        return None if found or dotenv else False

    def invocation(self, ctx: RunContext) -> Invocation:
        agent = ctx.agent
        free = ctx.may == permissions.ALL_BUT_DENIED
        permission = agent.permission or ("yolo" if free else DEFAULT_PERMISSION)
        if permission not in (*APPROVAL_MODES, kit.ANSWER):
            raise ValueError(
                f"Gemini CLI takes the permission mode {' or '.join(APPROVAL_MODES)}, not"
                f" {permission!r}"
            )
        notes: list[str] = []
        # --skip-trust: headless mode refuses a folder nobody has trusted, as a new worktree is.
        argv = [EXECUTABLE, "--output-format", "stream-json", "--skip-trust"]
        argv += ["--approval-mode", APPROVAL_MODES.get(permission, ANSWER_MODE)]
        if agent.session_id:
            argv += ["--resume", agent.session_id]
        if ctx.model:
            argv += ["--model", ctx.model]
        if ctx.effort:
            notes.append(f"effort {ctx.effort} is ignored: Gemini CLI has no option for it")
        config.private_dir()  # its mode, before anything is made in it
        folder = config.agent_files_dir(agent.id) / FILES_DIR
        folder.mkdir(mode=config.PRIVATE_DIR_MODE, parents=True, exist_ok=True)
        files = {}
        rules = turn_policy(ctx, permission)
        policy = folder / "policy.toml" if rules else None
        if policy:
            files[policy] = rules
        defaults = folder / "system-defaults.json"
        files[defaults] = json.dumps(turn_settings(ctx, policy, notes), indent=2)
        extra_argv, extra_env = wired(ctx.wirings)  # no capability has a Gemini wiring yet
        prompt = kit.schema_in_prompt(kit.with_role_prefix(ctx), ctx.output_schema)
        if prompt.startswith("/"):  # it would be read as a command of the CLI
            prompt = f"\n{prompt}"
        self._structured = bool(ctx.output_schema)
        return Invocation(
            argv=[*argv, *extra_argv],
            stdin=prompt,
            env={
                **extra_env,
                DEFAULTS_ENV: str(defaults),
                MACHINE_DEFAULTS_ENV: str(machine_defaults()),
                "NO_BROWSER": "true",  # a missing login fails the turn, and opens no page
            },
            unset_env=list(NESTED_ENV),
            private_files=files,
            notes=notes,
        )

    @staticmethod
    def lost_session(error: str) -> bool:
        return any(text in error.lower() for text in LOST_SESSION)

    def stream(self) -> Stream:
        return Stream(structured=self._structured)

    def parse(self, line: str) -> list[Event]:
        return Stream().feed(line)

    def attach_command(self, agent: Agent) -> list[str]:
        return [EXECUTABLE, "--resume", agent.session_id or ""]


class Stream(kit.JsonLines):
    """The events of `gemini --output-format stream-json`. The text comes in pieces, which are
    put together up to the next tool call or the end; the `result` line has no text, so the
    answer is the last text. A turn that fails before it starts (no login, an unknown session)
    has no line at all, only stderr."""

    def __init__(self, structured: bool = False) -> None:
        self.structured = structured
        self.pieces: list[str] = []
        self.last_text = ""
        self.shell_calls: dict[Any, Any] = {}  # id -> the arguments
        self.edit_calls: dict[Any, str] = {}  # id -> the file's path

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
        if kind == "init":
            # Its `model` may be an alias, as `auto`; the one used is in the result's stats.
            return [Event("session", session_id=data.get("session_id"))]
        if kind == "message":
            if data.get("role") == "assistant" and isinstance(data.get("content"), str):
                self.pieces.append(data["content"])
            return []
        if kind == "tool_use":
            name, args = str(data.get("tool_name")), data.get("parameters")
            args = args if args is not None else {}
            if name == SHELL_TOOL:
                self.shell_calls[data.get("tool_id")] = args
            elif name in EDIT_TOOLS and isinstance(args, dict) and args.get("file_path"):
                self.edit_calls[data.get("tool_id")] = str(args["file_path"])
            call = ToolCall(name, args, data.get("tool_id"))
            events = [*self.said(), Event("tool", f"{name} {brief(args)}", call=call)]
            if name == TODO_TOOL and isinstance(args, dict):
                events += kit.checklist(args.get("todos"), text="description")
            return events
        if kind == "tool_result":
            return self._tool_result(data)
        if kind == "error":
            level = "error" if data.get("severity") == "error" else "info"
            return [*self.said(), Event(level, brief(data.get("message") or data, 2000))]
        if kind == "result":
            return [*self.said(), self._result(data)]
        return []

    def _tool_result(self, data: dict) -> list[Event]:
        done = ToolCall(id=data.get("tool_id"), output=tool_output(data.get("output")))
        if data.get("status") == "error":
            done.ok, done.output = False, self._message(data)
            events = [Event("tool_result", "error: " + brief(done.output), call=done)]
            if WOULD_ASK in done.output and done.id in self.shell_calls:
                events.append(Event(ASK, ask=Ask.of(SHELL_TOOL, self.shell_calls[done.id])))
            return events
        done.ok = True
        if done.id in self.shell_calls:
            # `success` only says that the command ran. Its exit code is told only when it failed
            # without any output.
            done.ok = False if (done.output or "").startswith(SHELL_FAILED) else None
            code = EXIT_CODE.match(done.output or "")
            done.exit_code = int(code.group(1)) if code else None
        elif done.id in self.edit_calls:  # without its diff
            done.edits = [FileEdit(self.edit_calls[done.id])]
        return [Event(TOOL_DONE, call=done)] if done.id else []

    @staticmethod
    def _message(data: dict) -> str:
        error = data.get("error")
        found = error.get("message") if isinstance(error, dict) else error
        return str(found or data.get("output") or "")

    def _result(self, data: dict) -> Event:
        failed = data.get("status") != "success"
        # Without a message the error line before it says why (the runner uses that one).
        text = self._message(data) if failed else self.last_text
        return Event(
            "result",
            text,
            is_error=failed,
            structured=kit.extract_json(text) if self.structured and not failed else None,
            usage=self._usage(data.get("stats")),
        )

    @staticmethod
    def _usage(stats: Any) -> Usage | None:
        """The tokens of this process, so of this turn, over all its model requests.
        `input_tokens` is the whole prompt, `input` the part that was not cached. The total
        also counts the thinking, which `output_tokens` leaves out."""
        if not isinstance(stats, dict) or not stats.get("total_tokens"):
            return None
        total, prompt, output, cached, fresh = (
            int(stats.get(key) or 0)
            for key in ("total_tokens", "input_tokens", "output_tokens", "cached", "input")
        )
        models = stats.get("models")
        models = models if isinstance(models, dict) else {}
        by_total = {
            name: used.get("total_tokens") or 0
            for name, used in models.items()
            if isinstance(used, dict)
        }
        return Usage(
            input_tokens=fresh,
            output_tokens=max(output, total - prompt),
            cache_read_tokens=cached,
            model=max(by_total, key=by_total.__getitem__) if by_total else None,
        )
