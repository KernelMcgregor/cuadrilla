"""Google's Antigravity CLI in headless mode: `agy --input-format stream-json --output-format
stream-json`.

The prompt goes to stdin as one `user` event; the CLI ends once the turn has answered and stdin
is closed, so nothing of the prompt is in the process list. A conversation is resumed with
`--conversation <id>`; the id is in every line of the stream.

What a turn adds to the user's setup is on its command line, never in their files: the mode,
`--settings` (keys that override `~/.gemini/antigravity-cli/settings.json` for this session
only, never saved), the model, the effort and the answer schema. The user's settings, rules,
GEMINI.md and AGENTS.md files and MCP servers load as in their own sessions.

The CLI takes MCP servers only from files: `~/.gemini/config/mcp_config.json` and the
workspace's `.agents/mcp_config.json`; no option or variable adds one for a turn. So a turn has
no `orch` server: writing one into either file would change the user's setup or the worktree.

The facts about the CLI were read from its documentation (antigravity.google/docs/cli, for
1.6), not observed in a run; the names and path arguments of the tools that write files also from
the published binary 1.6.3.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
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

EXECUTABLE = "agy"
DEFAULT_PERMISSION = "default"
PERMISSIONS = (DEFAULT_PERMISSION, "yolo")
# `default`: edits in the worktree (the mode) and shell commands, web requests and MCP tools
# (the setting) run without asking; the user's own ask and deny rules still apply.
DEFAULT_SETTINGS = {"toolPermission": "always-proceed"}
# Only edits in the worktree: a command that would ask is skipped.
EDIT_SETTINGS = {"toolPermission": "request-review"}
# For a small question (kit.ANSWER): each kind of action denied, which holds in every mode, and
# what no rule names would ask, which headless mode skips.
ANSWER_SETTINGS = {
    "toolPermission": "strict",
    "permissions": {
        "deny": [
            f"{action}(*)"
            for action in ("command", "write_file", "read_file", "mcp", "read_url", "execute_url")
        ]
    },
}
MODEL_LIST_TIMEOUT = 15
# Every process of the CLI may update it; agents run several at once.
NO_UPDATE = {"AGY_CLI_DISABLE_AUTO_UPDATE": "true"}

SUCCESS = "SUCCESS"
SHELL_TOOL = "run_command"
# The tools that write a file -> the argument with its path. 1.6.3 has two sets, and which one a
# turn has is the CLI's choice. None of them deletes a file.
EDIT_TOOLS = {
    "write_file": "Path",
    "edit_file": "Path",
    "write_to_file": "TargetFile",
    "replace_file_content": "TargetFile",
    "multi_replace_file_content": "TargetFile",
}
# A model slug, as `agy models` lists them: `gemini-3.1-pro-high`.
SLUG = re.compile(r"[a-z0-9][a-z0-9._/]*(?:-[a-z0-9._/]+)+")
# How a turn fails when `--conversation` names one the CLI does not have (1.5.20 and later;
# the wording was not observed, so any of these with "conversation").
LOST_CONVERSATION = ("not found", "unknown", "invalid", "does not exist", "no such")


def user_message(prompt: str) -> str:
    """The stdin of a turn: the prompt as the one `user` event of a stream-json input."""
    return json.dumps({"event": "user", "message": {"content": prompt}}) + "\n"


def user_rules(notes: list[str]) -> dict[str, Any]:
    """The `permissions` of the user's own settings: a turn's `--settings` may replace them
    whole, so they go in with the turn's."""
    path = Path.home() / ".gemini" / "antigravity-cli" / "settings.json"
    try:
        rules = json.loads(path.read_text(encoding="utf-8")).get("permissions")
    except FileNotFoundError:
        return {}
    except OSError, ValueError, AttributeError:
        notes.append(f"the permission rules of {path} may not hold: it could not be read")
        return {}
    return rules if isinstance(rules, dict) else {}


def turn_settings(ctx: RunContext, notes: list[str]) -> dict[str, Any]:
    """The turn's `--settings` in the default mode: the nearest `toolPermission`, and the deny
    list beside the user's own rules. `always-proceed` is the most a turn gets: whether deny
    rules hold with `--dangerously-skip-permissions` is not documented."""
    if ctx.may is None:
        return DEFAULT_SETTINGS
    rules = user_rules(notes)
    own = rules.get("deny") if isinstance(rules.get("deny"), list) else []
    denied = [f"command(regex:^{permissions.expression(each)}$)" for each in ctx.denied]
    chosen = EDIT_SETTINGS if ctx.may == permissions.EDIT else DEFAULT_SETTINGS
    return {**chosen, "permissions": {**rules, "deny": [*own, *denied]}}


def request_model_list() -> str:
    """The output of `agy models`, asked outside any project. Raises OSError or
    subprocess.SubprocessError."""
    env = {**os.environ, **NO_UPDATE}
    code, out, err = kit.run_cli(
        [EXECUTABLE, "models"], MODEL_LIST_TIMEOUT, env=env, cwd=config.private_dir()
    )
    if code:
        raise subprocess.SubprocessError(f"exit {code}: {brief(err, 200)}")
    return out


def parse_model_list(output: str) -> list[tuple[str, str]]:
    """The models of `agy models` as (slug, name): the first word of each line that is a slug,
    the rest of the line its name (the slug when there is none). Headings and tips are left
    out. The format was not observed: the documentation shows only the slugs."""
    models = []
    for raw in output.splitlines():
        words = raw.strip().lstrip("-*• ").split(None, 1)
        if not words or not SLUG.fullmatch(words[0]):
            continue
        name = words[1].strip(" -–:") if len(words) > 1 else ""
        models.append((words[0], name or words[0]))
    return list(dict.fromkeys(models))


def _lookup_models() -> kit.Models:
    """The listed models; none when the CLI is missing or fails."""
    try:
        return parse_model_list(request_model_list()), None
    except OSError, subprocess.SubprocessError:
        return [], None


class AgyProvider:
    name = "agy"
    efforts = ("low", "medium", "high", "xhigh", "max")
    label = "Antigravity CLI"
    description = (
        "Google's coding agent CLI for personal accounts, run as agy --output-format stream-json"
    )
    executable = EXECUTABLE
    version_args = ("--version",)
    min_version = (1, 6)  # the version this was written from
    login_args = ("login", "--status")  # exits 1 when not signed in
    reports_cost = False
    role_prompt = "first_turn"
    limits = (
        f"cannot reach the `orch` tools: no messages to other agents and no sub-agents, so it"
        f" is no use as a lead; Antigravity CLI takes MCP servers only from the user's or the"
        f" worktree's files, which {config.PROJECT_NAME} does not change",
        "reports no cost: budgets do not count its turns",
        "gets its role prompt and attribution only in the first turn",
        "cannot compact: Antigravity CLI compacts on its own, and that is not reported",
        "does not report the context size",
        f"takes no MCP servers added in {config.PROJECT_NAME} (`mcp:<name>`)",
        "of the loadout nothing applies: the user's Antigravity settings, rules, GEMINI.md"
        " and AGENTS.md files, MCP servers, plugins and hooks load as in the user's own"
        " sessions",
        "has no sandbox unless the user's settings turn one on",
        "skips an action its permissions would ask about, and the turn goes on",
        "does not tell a shell command that failed from one that succeeded",
    )
    reports_context = False
    carries_mcp_servers = False
    credit = kit.Credit("[Antigravity CLI](https://antigravity.google)", kit.TRAILER_IF_ADDED)
    cache_effect = {"model": "restarts", "effort": "may restart"}
    config_env = ()  # its folders are fixed under ~/.gemini
    # The fast model that every plan has, free ones too; the name holds the effort.
    quick_turn = QuickTurn("gemini-helium-low", None, kit.ANSWER)

    model_vendor = "google"
    # An empty list (the CLI missing or failing) is asked for again.
    catalog = kit.ModelCatalog(_lookup_models, retry_when=lambda models, note: not models)

    def models(self) -> list[tuple[str, str]]:
        """What `agy models` lists. Asked once per process, and again after a refresh
        (catalog.forget) or once an empty answer is kit.MODEL_LIST_RETRY_SECONDS old."""
        return self.catalog.models(self)

    def invocation(self, ctx: RunContext) -> Invocation:
        agent = ctx.agent
        permission = agent.permission or DEFAULT_PERMISSION
        if permission not in (*PERMISSIONS, kit.ANSWER):
            raise ValueError(
                f"Antigravity CLI takes the permission mode {' or '.join(PERMISSIONS)}, not"
                f" {permission!r}"
            )
        notes: list[str] = []
        argv = [EXECUTABLE, "--input-format", "stream-json", "--output-format", "stream-json"]
        # A prompt is never read as a command of the CLI, which would end the turn.
        argv.append("--disable-slash-commands")
        if permission != kit.ANSWER:
            argv += ["--mode", "accept-edits"]
        if permission == DEFAULT_PERMISSION:
            argv += ["--settings", json.dumps(turn_settings(ctx, notes))]
        elif permission == kit.ANSWER:
            argv += ["--settings", json.dumps(ANSWER_SETTINGS)]
        else:
            argv.append("--dangerously-skip-permissions")
        if agent.session_id:
            argv += ["--conversation", agent.session_id]
        if ctx.model:
            argv += ["--model", ctx.model]
        if ctx.effort:
            argv += ["--effort", ctx.effort]
        if ctx.output_schema:
            argv += ["--json-schema", json.dumps(ctx.output_schema)]
        extra_argv, extra_env = wired(ctx.wirings)  # no capability has an agy wiring yet
        prompt = kit.with_role_prefix(ctx)
        if prompt.startswith("/"):
            prompt = f"\n{prompt}"
        return Invocation(
            argv=[*argv, *extra_argv],
            stdin=user_message(prompt),
            env={**extra_env, **NO_UPDATE},
            notes=notes,
        )

    @staticmethod
    def lost_session(error: str) -> bool:
        said = error.lower()
        return "conversation" in said and any(text in said for text in LOST_CONVERSATION)

    def stream(self) -> Stream:
        return Stream()

    def parse(self, line: str) -> list[Event]:
        return Stream().feed(line)

    def attach_command(self, agent: Agent) -> list[str]:
        return [EXECUTABLE, "--conversation", agent.session_id or ""]


class Stream(kit.JsonLines):
    """The events of `agy --output-format stream-json`: one `init`, `step_update` lines and
    one `result`. The text comes in pieces (`text_delta`), which are put together up to the
    next tool step or the end; the result's `response` is the answer. A tool step's call and
    its outcome come in one `tool_info`, the call perhaps earlier while the step is ACTIVE.
    A turn that fails before it starts (no login) may have no line at all, only stderr."""

    def __init__(self) -> None:
        self.pieces: list[str] = []
        self.last_text = ""
        self.called: set[str] = set()  # the tool steps whose call was reported
        self.edit_steps: dict[str, str] = {}  # step id -> the file's path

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
        kind = data.get("event")
        body = data.get(kind) if isinstance(kind, str) else None
        body = body if isinstance(body, dict) else {}
        if kind == "init":
            return [Event("session", session_id=data.get("conversation_id"))]
        if kind == "step_update":
            return self._step(body)
        if kind == "result":
            return [*self.said(), self._result(body)]
        return []

    def _step(self, step: dict) -> list[Event]:
        kind = step.get("step_type")
        if kind == "agent_response":
            if isinstance(step.get("text_delta"), str):
                self.pieces.append(step["text_delta"])
            return []
        if kind != "tool":
            return []
        info = step.get("tool_info")
        info = info if isinstance(info, dict) else {}
        step_id = f"step-{step.get('step_index')}"
        events = self.said()
        if step_id not in self.called and (info or step.get("tool_name")):
            self.called.add(step_id)
            name = str(info.get("name") or step.get("tool_name"))
            args = info.get("parameters")
            args = args if args is not None else {}
            given = args
            if name == SHELL_TOOL and isinstance(args, dict) and "CommandLine" in args:
                given = {**args, "command": args["CommandLine"]}  # as ToolCall.input has it
                del given["CommandLine"]
            call = ToolCall(name, given, step_id)
            events.append(Event("tool", f"{name} {brief(args)}", call=call))
        if path := edited_path(info.get("name") or step.get("tool_name"), info.get("parameters")):
            self.edit_steps[step_id] = path
        if step.get("state") == "DONE" and step_id in self.called:
            events.append(self._tool_result(step_id, step, info))
        return events

    def _tool_result(self, step_id: str, step: dict, info: dict) -> Event:
        done = ToolCall(id=step_id, output=tool_output(info.get("output")))
        error = info.get("error")
        if error:
            message = error.get("message") if isinstance(error, dict) else error
            done.ok, done.output = False, str(message or done.output or "")
            return Event("tool_result", "error: " + brief(done.output), call=done)
        name = info.get("name") or step.get("tool_name")
        # A command's exit code is not reported: only that it ran.
        done.ok = None if name == SHELL_TOOL else True
        if step_id in self.edit_steps:  # without its diff
            done.edits = [FileEdit(self.edit_steps[step_id])]
        return Event(TOOL_DONE, call=done)

    def _result(self, data: dict) -> Event:
        failed = data.get("status") != SUCCESS
        if failed:
            text = str(data.get("error") or f"Antigravity CLI ended {data.get('status')}")
        else:
            response = data.get("response")
            text = response if isinstance(response, str) and response else self.last_text
        structured = data.get("structured_output") if not failed else None
        return Event(
            "result",
            text,
            is_error=failed,
            structured=structured,
            usage=self._usage(data),
        )

    @staticmethod
    def _usage(data: dict) -> Usage | None:
        """The tokens of the result. `input_tokens` is the whole prompt, cache reads included;
        `thinking_tokens` is not added, as the total counts input and output only. Figures over
        more than this process's one prompt (`num_turns` above 1: the whole conversation)
        are marked cumulative, and the runner takes this turn's share."""
        used = data.get("usage")
        if not isinstance(used, dict) or not used.get("total_tokens"):
            return None
        prompt, output, cached = (
            int(used.get(key) or 0)
            for key in ("input_tokens", "output_tokens", "cache_read_tokens")
        )
        turns = data.get("num_turns")
        return Usage(
            input_tokens=max(prompt - cached, 0),
            output_tokens=output,
            cache_read_tokens=cached,
            cumulative=isinstance(turns, int) and turns > 1,
            session_id=data.get("conversation_id") or None,
        )


def edited_path(tool: Any, given: Any) -> str | None:
    """The file a tool call writes; None: no such tool, or no path among its arguments."""
    key = EDIT_TOOLS.get(tool) if isinstance(tool, str) else None
    path = given.get(key) if key and isinstance(given, dict) else None
    return path if isinstance(path, str) and path else None
