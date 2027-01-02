"""Claude Code in headless mode: `claude -p --output-format stream-json`."""

from __future__ import annotations

import json
import os
import re
import shlex
import subprocess
import sys
import tempfile
import uuid
from collections.abc import Iterable, Mapping, Sequence
from pathlib import Path
from typing import Any

from .. import commit_guard, config, memory_guard, ownership_guard, permissions, plan_guard
from ..loadout import Loadout
from ..models import (
    ASK,
    HOOK_CALL,
    HOOKS_TAKEN,
    MCP_TOOLS,
    SIGN_IN,
    Agent,
    Ask,
    Event,
    HookCall,
    Usage,
)
from . import kit
from .base import (
    NOTIFICATION_RESULT,
    TOOL_DONE,
    FileEdit,
    Invocation,
    Planning,
    QuickTurn,
    RunContext,
    Support,
    ToolCall,
    Wiring,
    brief,
    tool_output,
    wired,
)
from .stream_hooks import ENV, OPENING, POLICY, StreamHooks

# Set by a parent Claude Code session; a child must not believe it is that session.
PARENT_SESSION_ENV = [
    "CLAUDECODE",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_CODE_CHILD_SESSION",
    "CLAUDE_CODE_SESSION_ATTENDED",
    "CLAUDE_CODE_MESSAGING_SOCKET",
    "CLAUDE_CODE_MESSAGING_TOKEN",
    "CLAUDE_PID",
    "CLAUDE_EFFORT",
]

DEFAULT_PERMISSION = "auto"
PLAN_PERMISSION = "plan"  # a planning turn (plans.py), whatever the agent's own mode
# `claude -p` offers no ExitPlanMode unless a host answers permission prompts (verified with
# Claude Code 2.1.330), so a planning turn names one: `stdio`, the stream-json control
# protocol. The runner closes stdin after a planning turn's prompt (another turn's stays open for
# the answers, Invocation.asks), so a prompt that does come up fails
# with "Stream closed" and the call is refused; plan_guard refuses ExitPlanMode before that.
PLAN_PROMPT_TOOL = "stdio"
# What an agent may do without asking (RunContext.may) as the CLI's options. The CLI's deny rules
# hold in every mode, also without its permission checks (verified with Claude Code 2.1.330).
MODES = {
    permissions.EDIT: ("--permission-mode", "acceptEdits"),
    permissions.SAFE_COMMANDS: ("--permission-mode", "auto"),
    permissions.ALL_BUT_DENIED: ("--dangerously-skip-permissions",),
}
# With a host for its permission prompts the CLI offers its own questions and plan mode too.
# Agents ask with `request_decision`, and plan only in plan review, where a hook holds
# ExitPlanMode.
QUESTION_TOOL = "AskUserQuestion"
PLAN_TOOLS = ("EnterPlanMode", "ExitPlanMode")

# The file a memory write renders for plain Claude Code sessions: memory.RULES, which this
# layer cannot import (a test keeps the two the same). An agent's turn leaves it out.
MEMORY_RULES = ".claude/rules/agents-memory.md"

# Removes `run_in_background` from the Bash tool and keeps commands in the foreground
# (verified with Claude Code 2.1.322). Set for leads: a background command keeps the CLI
# alive after its answer, and a lead must stay reachable between turns.
NO_BACKGROUND_ENV = {"CLAUDE_CODE_DISABLE_BACKGROUND_TASKS": "1"}

# The capability `chrome` (capabilities.py): Claude in Chrome's browser tools. On: the CLI's
# `--chrome`. Off: CLAUDE_CODE_ENABLE_CFC=0, so the user's own `claudeInChromeDefaultEnabled`
# does not reach agents; a CLI too old to know it ignores the variable (and `--no-chrome`
# would make it fail). Its browser tools are MCP tools (`mcp__claude-in-chrome__…`).
CHROME = Support(
    on=Wiring(argv=("--chrome",), mcp_tools=True),
    off=Wiring(env={"CLAUDE_CODE_ENABLE_CFC": "0"}),
)

# The built-in tool that loads MCP tools' schemas on demand. Claude Code defers MCP tools
# only when it is among the built-in tools: a `--tools` list without it sends every MCP
# tool's full schema with every request (verified with Claude Code 2.1.322). The CLI's
# default set has it; ENABLE_TOOL_SEARCH, when inherited, still applies as the CLI reads it.
TOOL_SEARCH = "ToolSearch"
# The CLI's tools for the agent's own task list, which is its checklist (checklists.py). For
# current models the CLI offers them only when `--tools` names them or, with its default set,
# when the variable is set (seen in the `init` line of 2.1.330).
TASK_TOOLS = ("TaskCreate", "TaskUpdate", "TaskList")
TASK_TOOLS_ENV = {"CLAUDE_CODE_ENABLE_TODO_TOOLS": "1"}
TASK_CREATED = re.compile(r"Task #(\S+) created successfully")

OWN_SERVER = kit.OWN_SERVER


def config_entry(entry: Mapping[str, Any]) -> dict[str, Any]:
    """An MCP server's entry as a turn's configuration file gets it: as given, `${NAME}`
    references unexpanded (Claude Code expands them from its environment: in a stdio
    entry's command, args and env values, a remote entry's url and header values; seen
    with Claude Code 2.1.322), and without an empty `args`, `env` or `headers`."""
    return {
        key: dict(value) if isinstance(value, Mapping) else value
        for key, value in entry.items()
        if not (key in ("args", "env", "headers") and not value)
    }


def server_statuses(data: dict) -> dict[str, str] | None:
    """The MCP servers' statuses of a `system`/`init` line: {"<name>": "connected", …}
    from its `mcp_servers` [{"name", "status"}, …]; None when it has no such list."""
    listed = data.get("mcp_servers")
    if not isinstance(listed, list):
        return None
    return {
        entry["name"]: entry["status"]
        for entry in listed
        if isinstance(entry, dict)
        and isinstance(entry.get("name"), str)
        and isinstance(entry.get("status"), str)
    }


def offered_tools(data: dict) -> dict[str, list[dict[str, Any]]] | None:
    """What the MCP servers offer, of the answer to `tools_request`: {server: [{"name",
    "annotations"}]}; None: this is another answer. Seen with Claude Code 2.1.358, which gives the
    hints of a tool (`readOnly`) and not its description or arguments."""
    response = data.get("response")
    answer = response.get("response") if isinstance(response, dict) else None
    servers = answer.get("mcpServers") if isinstance(answer, dict) else None
    if not isinstance(servers, list):
        return None
    return {
        server["name"]: [
            {"name": tool["name"], "annotations": tool.get("annotations")}
            for tool in server.get("tools") or ()
            if isinstance(tool, dict) and isinstance(tool.get("name"), str)
        ]
        for server in servers
        if isinstance(server, dict) and isinstance(server.get("name"), str)
    }


# The picker's fallback when the installed CLI cannot say what it offers.
FALLBACK_MODELS = ("fable", "opus", "sonnet", "haiku")
MODEL_LIST_TIMEOUT = 20
UNAVAILABLE_NOTE = "model list unavailable: showing aliases"
GENERIC_NOTE = "model list may be incomplete"
_INIT_ID = "orch-models"


def request_model_list() -> str:
    """The CLI's answer to an SDK `initialize` control request (stdout, stream-json).

    The answer lists the models of the account like the `/model` picker. No user message is
    sent, so no model request is made; closing stdin ends the CLI after its answer. No user
    settings (hooks, plugins) or MCP servers are loaded and no session is saved.
    """
    request = {
        "type": "control_request",
        "request_id": _INIT_ID,
        "request": {"subtype": "initialize"},
    }
    argv = ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json"]
    argv += ["--verbose", "--strict-mcp-config", "--setting-sources", "project,local"]
    argv += ["--no-session-persistence"]
    env = {k: v for k, v in os.environ.items() if k not in PARENT_SESSION_ENV}
    with tempfile.TemporaryDirectory(prefix="orch-models-") as cwd:
        code, out, err = kit.run_cli(
            argv, MODEL_LIST_TIMEOUT, stdin=json.dumps(request) + "\n", env=env, cwd=cwd
        )
    if code:
        raise subprocess.SubprocessError(f"exit {code}: {brief(err, 200)}")
    return out


def parse_model_list(output: str) -> list[tuple[str, str]]:
    """(value, label) pairs from the `initialize` answer; the label carries the version."""
    return [_model_choice(entry) for entry in model_entries(output)]


def model_entries(output: str) -> list[dict]:
    """The model entries of the `initialize` answer (each with a string `value`)."""
    for line in output.splitlines():
        try:
            data = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(data, dict) or data.get("type") != "control_response":
            continue
        response = data.get("response")
        if not isinstance(response, dict):
            continue
        if response.get("request_id") != _INIT_ID:
            continue
        if response.get("subtype") != "success":
            raise ValueError(f"initialize failed: {brief(response.get('error', response), 200)}")
        answer = response.get("response")
        entries = answer.get("models") if isinstance(answer, dict) else None
        if not isinstance(entries, list):
            raise ValueError("initialize answer has no model list")
        models = [m for m in entries if isinstance(m, dict) and _text(m.get("value"))]
        if not models:
            raise ValueError("initialize answer lists no models")
        return models
    raise ValueError("no initialize answer")


def looks_generic(entries: list[dict]) -> bool:
    """The short list the CLI gives before it knows the account: no full model ids, or
    names without a version (seen: "Opus" for `opus`, "Fable" for `claude-fable-5-1[1m]`)."""
    others = [entry for entry in entries if entry["value"] != "default"]
    full_ids = any(entry["value"].startswith("claude-") for entry in others)
    unversioned = any(not _has_digit(_display_name(entry)) for entry in others)
    return not full_ids or unversioned


def _text(value: object) -> str:
    return value.strip() if isinstance(value, str) else ""


def _has_digit(text: str) -> bool:
    return any(c.isdigit() for c in text)


def _display_name(entry: dict) -> str:
    return _text(entry.get("displayName")) or entry["value"]


def _model_choice(entry: dict) -> tuple[str, str]:
    value, label, resolved = entry["value"], _display_name(entry), _text(entry.get("resolvedModel"))
    if value == "default":
        # Not the picker's "inherit": an own `default` runs the CLI's default, whatever that
        # is at the time; the model named here is the one it stood for at lookup.
        return value, f"Claude Code default (now {resolved})" if resolved else "Claude Code default"
    if not _has_digit(label) and resolved and resolved != label:
        label = f"{label} · {resolved}"  # a name without a version: add the model it stands for
    return value, label


def _lookup_models() -> kit.Models:
    """The picker's list and its note: the aliases when the CLI cannot say."""
    try:
        entries = model_entries(request_model_list())
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        print(f"claude model list unavailable ({exc}); showing aliases", file=sys.stderr)
        return list(FALLBACK_MODELS), UNAVAILABLE_NOTE
    models = [_model_choice(entry) for entry in entries]
    return models, GENERIC_NOTE if looks_generic(entries) else None


def compaction_text(usage: Usage) -> str:
    """`context compacted (manual): 48450 -> 901 tokens` for a compaction's usage."""

    def size(value: int | None) -> str:
        return "?" if value is None else str(value)

    sizes = f"{size(usage.compact_pre_tokens)} -> {size(usage.compact_post_tokens)} tokens"
    return f"context compacted ({usage.compact_trigger}): {sizes}"


def memory_guarded(loadout: Loadout, owned: Ownership | None = None) -> bool:
    """Whether `memory` adds Write/Edit behind the guard: only where the tools grant no
    writing of their own (confining a worker's Write would break it, and the CLI's default
    set writes anywhere already), and not for an agent with owned paths (both guards would
    refuse every write)."""
    tools = loadout.tools
    return (
        loadout.memory
        and owned is None
        and tools is not None
        and not set(tools) & set(memory_guard.PATH_FIELDS)
    )


# An agent's owned paths: (its working directory, the paths relative to it).
type Ownership = tuple[str, list[str]]


def ownership(agent: Agent) -> Ownership | None:
    """The agent's owned paths (agents.owned_paths) and its identity file, None when it has
    no restriction."""
    if not agent.owned_paths:
        return None
    owned = [*json.loads(agent.owned_paths), config.identity_path(agent.id)]
    return agent.cwd, ownership_guard.check_owned(owned)


def _guard(module: Any, *args: str) -> dict:
    """A PreToolUse entry that runs a guard script before the file-writing tools. The CLI
    runs commands through /bin/sh; `|| exit 2` refuses the write when the guard's
    interpreter cannot start."""
    command = shlex.join([sys.executable, "-I", module.__file__, *args]) + " || exit 2"
    return {"matcher": module.MATCHER, "hooks": [{"type": "command", "command": command}]}


def subject_hook() -> dict:
    """The PreToolUse entry that warns of a commit's long subject (commit_guard.py). It refuses
    nothing, so it needs no canary, and the call goes ahead when it cannot start."""
    command = shlex.join([sys.executable, "-I", commit_guard.__file__, commit_guard.SUBJECTS])
    return {
        "matcher": commit_guard.MATCHER,
        "hooks": [{"type": "command", "command": command}],
    }


def _plans_args(planning: Planning | None) -> list[str]:
    """A file guard's `--plans`: on a planning turn, plan mode writes its plan file to the
    plans directory before ExitPlanMode, and the guard must let that write through."""
    return ["--plans", str(planning.plans_dir)] if planning else []


def memory_hook(planning: Planning | None = None) -> dict:
    """The guard that confines the file-writing tools to the session's memory directory
    (and, on a planning turn, its plan file)."""
    return _guard(memory_guard, *_plans_args(planning))


def ownership_hook(owned: Ownership, planning: Planning | None = None) -> dict:
    """The guard that confines the file-writing tools to the agent's owned paths (and, on a
    planning turn, its plan file)."""
    root, paths = owned
    return _guard(ownership_guard, *_plans_args(planning), root, *paths)


def plan_hook(planning: Planning) -> dict:
    """The guard that holds ExitPlanMode and hands the plan over for review."""
    return _guard(plan_guard, str(planning.plans_dir), planning.agent_id, str(planning.record))


def stop_hook(command: Sequence[str]) -> dict:
    """The Stop entry that runs `command` as the turn ends (core/done_stop.py). Its answer
    `{"decision": "block", "reason": ...}` on stdout has the turn go on; the CLI writes the
    turn's result only once it lets the turn end."""
    hook = {"type": "command", "command": shlex.join(command), "timeout": STOP_SECONDS}
    return {"hooks": [hook]}


def agent_settings(
    canary: Path, guards: Sequence[dict], plans_directory: str | None = None
) -> dict:
    """A turn's `--settings`: a SessionStart hook that creates `canary` as proof that this
    session runs its hooks, and the PreToolUse `guards` (memory_hook, ownership_hook,
    plan_hook). Every guard must let a call through for it to run. `plans_directory`: where
    plan mode keeps its plan files (a planning turn's task folder).

    Hooks may be off in a session (`disableAllHooks` at any level, a policy's
    `allowManagedHooksOnly`): the runner sends the prompt only once `canary` exists. Without
    it, a turn relaunches without `memory`, and a turn with owned paths fails (runner.py).
    Verified with Claude Code 2.1.322: with `--input-format stream-json` SessionStart hooks
    run before the CLI reads any input, on fresh and resumed turns; hooks from `--settings`
    load with `--setting-sources project,local`.
    Verified with Claude Code 2.1.330, in `-p --permission-mode plan` with
    `--permission-prompt-tool` (PLAN_PROMPT_TOOL): PreToolUse hooks run for ExitPlanMode,
    whose input carries the plan as `tool_input.plan` (and the CLI's own plan file as
    `planFilePath`), and a relative `plansDirectory` resolves against the working directory.
    """
    touch = {"type": "command", "command": shlex.join(["touch", str(canary)])}
    settings: dict[str, Any] = {
        "hooks": {"SessionStart": [{"hooks": [touch]}], "PreToolUse": list(guards)}
    }
    if plans_directory is not None:
        settings["plansDirectory"] = plans_directory
    return settings


def skill_settings(hidden: Sequence[str]) -> dict:
    """`--settings` that hide skills from the session: `skillOverrides` drops them from the
    listing and the `/` menu; the deny rules refuse the Skill tool under any of their names,
    plugin skills too, which `skillOverrides` does not reach."""
    return {
        "skillOverrides": dict.fromkeys(hidden, "off"),
        "permissions": {"deny": [f"Skill(skill:{name})" for name in hidden]},
    }


def deny_rules(planning: bool, denied: Iterable[str] = permissions.DENIED) -> list[str]:
    """The turn's deny rules: `denied`, its deny list (RunContext.denied), and the tools nobody answers."""
    listed = [f"Bash({form})" for each in denied for form in permissions.forms(each)]
    return [*listed, QUESTION_TOOL, *(() if planning else PLAN_TOOLS)]


def memory_rules_settings() -> dict:
    """`--settings` that leave the memory rules file (MEMORY_RULES) out of an agent's turn: its
    Memory section lists the same entries, with docs/adr/0006-memory-precedence.md applied in
    code, and the file would repeat the raw indexes. Verified with Claude Code 2.1.330:
    `claudeMdExcludes` from `--settings` drops a `.claude/rules/` file, and nothing else."""
    return {"claudeMdExcludes": [f"**/{MEMORY_RULES}"]}


def no_attribution_settings() -> dict:
    """`--settings` that turn off Claude Code's own attribution: its commit trailer, its pull
    request line and the session link. An organization's managed settings outrank `--settings`.
    Read from the settings schema of Claude Code 2.1.330."""
    return {"attribution": {"commit": "", "pr": "", "sessionUrl": False}}


def memory_settings(canary: Path) -> dict:
    """`--settings` that confine the file-writing tools to the session's memory directory."""
    return agent_settings(canary, [memory_hook()])


def tool_search(
    loadout: Loadout, own_server: bool, wirings: Sequence[Wiring] = ()
) -> tuple[bool, bool]:
    """(add ToolSearch to the turn's `--tools`, keep the `orch` server's tools loaded upfront
    with `alwaysLoad`), by the loadout's `tool_search` (loadout.py). `own_server`: the turn
    has the `orch` server. Nothing is added to the CLI's default set (`tools = default`
    has ToolSearch) or to a list that names it already; `none` is a list like any other."""
    tools = loadout.tools
    if tools is None or TOOL_SEARCH in tools:
        return False, False
    brought = any(wiring.mcp_tools for wiring in wirings)
    if loadout.tool_search == "auto":
        return brought, brought and own_server
    if loadout.tool_search == "always":
        return brought or own_server, False
    return False, False


def stream_json_prompt(prompt: str) -> str:
    """The prompt as the single user message of `--input-format stream-json`."""
    message = {"role": "user", "content": [{"type": "text", "text": prompt}]}
    line = {"type": "user", "session_id": "", "message": message, "parent_tool_use_id": None}
    return json.dumps(line) + "\n"


def loadout_flags(loadout: Loadout, *args: Any, **options: Any) -> list[str]:
    """CLI flags for a loadout: those of `flags_and_hooks`, in a turn without connections."""
    return flags_and_hooks(loadout, *args, **options)[0]


def flags_and_hooks(
    loadout: Loadout,
    canary: Path | None = None,
    search: bool = False,
    owned: Ownership | None = None,
    hidden_skills: Sequence[str] = (),
    planning: Planning | None = None,
    no_commit: bool = False,
    memory_rules: bool = True,
    task_list: bool = False,
    denied: Sequence[str] = (),
    on_stop: Sequence[str] = (),
    warn_subjects: bool = False,
    attribution: bool = True,
    held: Sequence[str] = (),
) -> tuple[list[str], StreamHooks | None]:
    """CLI flags for a loadout. Needed on every turn: `--resume` does not remember them. And with
    `held`, the hooks that the runner gives on the stream instead (stream_hooks.py).

    `memory` takes effect only with a `canary` (see agent_settings) and a caller that
    waits for it before the prompt; `cuadrilla chat` passes none, so it gets no Write/Edit.
    `search`: add ToolSearch to a restricted tool list (tool_search). `owned`: the agent's
    owned paths, guarded by the same settings; they need a `canary` as well, and so does
    `planning` (a planning turn's ExitPlanMode guard and plans directory).
    `hidden_skills`: the skills a routed agent does not get (skill_settings), in the same
    settings. `no_commit`: refuse commits (commit_guard.py), with a `canary` too.
    `memory_rules`: False for an agent's turn, which leaves the memory rules file out
    (memory_rules_settings); `cuadrilla chat` keeps it.
    `task_list`: add TASK_TOOLS to a restricted tool list, for an agent's checklist.
    `denied`: permission rules that refuse, in the same settings (deny_rules).
    `on_stop`: the command of a Stop hook (stop_hook), which needs no canary: without it the work
    is checked after the turn alone.
    `warn_subjects`: warn an agent that has Bash and may commit of a long subject (subject_hook).
    `attribution`: False turns the CLI's own attribution off (no_attribution_settings).
    `held`: the MCP servers each of whose calls it asks for (RunContext.held). Seen with Claude Code
    2.1.358: an ask rule for a whole server asks for its reads too, in every permission mode, also
    without permission checks, and wins over an allow rule. A hook can answer what it asks, so only
    cuadrilla's run then, and `canary` names the file that exists if anybody else's do.
    """
    if owned is not None and canary is None:
        raise ValueError("owned paths are enforced by hooks: a canary must prove they run")
    if planning is not None and canary is None:
        raise ValueError("plan review is held by a hook: a canary must prove hooks run")
    if no_commit and canary is None:
        raise ValueError("commits are refused by a hook: a canary must prove hooks run")
    flags = []
    tools = loadout.tools
    guards = []
    if canary is not None and memory_guarded(loadout, owned):
        tools = (*tools, "Write", "Edit")
        guards.append(memory_hook(planning))
    if owned is not None:
        guards.append(ownership_hook(owned, planning))
    if planning is not None:
        guards.append(plan_hook(planning))
    if no_commit:
        guards.append(_guard(commit_guard))
    settings = {}
    if canary is not None and guards:
        plans_directory = planning.setting if planning else None
        settings = agent_settings(canary, guards, plans_directory)
    if warn_subjects and not no_commit and (tools is None or commit_guard.MATCHER in tools):
        hooks = settings.setdefault("hooks", {})
        hooks["PreToolUse"] = [*hooks.get("PreToolUse", []), subject_hook()]
    if on_stop:
        settings["hooks"] = {**settings.get("hooks", {}), "Stop": [stop_hook(on_stop)]}
    if hidden_skills:
        settings |= skill_settings(hidden_skills)
    if denied:
        hidden = settings.get("permissions", {}).get("deny", [])
        settings["permissions"] = {"deny": [*denied, *hidden]}
    if held:
        asks = {"ask": [f"mcp__{name}" for name in held]}
        settings["permissions"] = {**settings.get("permissions", {}), **asks}
    own_hooks = None
    if held:
        if canary is None:
            raise ValueError("calls are held only while no other hook can answer: name its file")
        groups = dict(settings.get("hooks", {}))
        groups.pop("SessionStart", None)  # the canary: these prove themselves in another way
        own_hooks = StreamHooks(groups, canary)
        settings["hooks"] = own_hooks.marker()
        settings["env"] = dict(ENV)
        flags += ["--managed-settings", json.dumps(POLICY)]
    if not memory_rules:
        settings |= memory_rules_settings()
    if not attribution:
        settings |= no_attribution_settings()
    if settings:
        flags += ["--settings", json.dumps(settings)]
    if search and tools is not None and TOOL_SEARCH not in tools:
        tools = (*tools, TOOL_SEARCH)
    if task_list and tools and loadout.tools:  # `none` stays none, also with ToolSearch added
        tools = (*tools, *(tool for tool in TASK_TOOLS if tool not in tools))
    if tools is not None:
        flags += ["--tools", ",".join(tools)]
    if loadout.strict_mcp:
        flags.append("--strict-mcp-config")
    if loadout.setting_sources is not None:
        flags += ["--setting-sources", ",".join(loadout.setting_sources)]
    if not loadout.slash_commands:
        flags.append("--disable-slash-commands")
    return flags, own_hooks


class ClaudeProvider:
    name = "claude"
    efforts = ("low", "medium", "high", "xhigh", "max")
    label = "Claude Code"
    description = "Anthropic's coding agent CLI, run as claude -p --output-format stream-json"
    executable = "claude"
    version_args = ("--version",)
    login_args = None  # not checked: no check known to be offline and free of prompts
    reports_cost = True
    role_prompt = "every_turn"
    limits: tuple[str, ...] = ()
    # Facts about the CLI as data of the provider (base.Provider's optional facts): its
    # attribution, what a change of model or effort does to the prompt cache, its config
    # home's variable, whether it reports the context size and takes capabilities' MCP servers.
    reports_context = True
    carries_mcp_servers = True
    enforces_ownership = True  # a PreToolUse hook (ownership_guard.py)
    reviews_plans = True  # plan mode, ExitPlanMode held by a PreToolUse hook (plan_guard.py)
    claude_skills = True  # routed vendored skills get their [claude.<skill>] overlays
    credit = kit.Credit("[Claude Code](https://claude.com/claude-code)", kit.TRAILER_AS_ASKED)
    cache_effect = {"model": "restarts", "effort": "may restart"}
    config_env = ("CLAUDE_CONFIG_DIR",)
    quick_turn = QuickTurn("haiku", "low", "default")

    model_vendor = "anthropic"
    models_note: str | None = None  # set when the list is the fallback or looks generic
    # A fallback or generic list (one with a note) is asked for again; a full one is kept.
    catalog = kit.ModelCatalog(_lookup_models, retry_when=lambda models, note: note is not None)

    def models(self) -> list[tuple[str, str]] | list[str]:
        """What Claude Code's own `/model` picker offers, as (value for --model, label).

        Asked from the installed CLI once per process; the aliases when that fails. A
        fallback or generic answer is asked for again once it is
        kit.MODEL_LIST_RETRY_SECONDS old.
        """
        return self.catalog.models(self)

    def invocation(self, ctx: RunContext) -> Invocation:
        agent = ctx.agent
        argv = ["claude", "-p", "--output-format", "stream-json", "--verbose"]
        if agent.session_id:
            argv += ["--resume", agent.session_id]
        else:
            argv += ["--session-id", str(uuid.uuid4()), "--name", agent.id]
        if ctx.planning or agent.permission or ctx.may is None:
            permission = PLAN_PERMISSION if ctx.planning else agent.permission
            argv += ["--permission-mode", permission or DEFAULT_PERMISSION]
        else:
            argv += MODES[ctx.may]
        if ctx.planning or ctx.may or ctx.held:
            argv += ["--permission-prompt-tool", PLAN_PROMPT_TOOL]
        # Named at random: nothing else in the session can know it in advance.
        owned = ownership(agent)
        guarded = (
            memory_guarded(ctx.loadout, owned)
            or owned is not None
            or bool(ctx.planning)
            or ctx.no_commit
            or bool(ctx.held)
        )
        canary = ctx.scratch / f"hooks-ran-{uuid.uuid4().hex}" if guarded else None
        search, keep_own = tool_search(ctx.loadout, ctx.mcp is not None, ctx.wirings)
        flags, hooks = flags_and_hooks(
            ctx.loadout,
            canary,
            search,
            owned,
            ctx.hidden_skills,
            ctx.planning,
            ctx.no_commit,
            memory_rules=False,
            task_list=True,
            denied=deny_rules(bool(ctx.planning), ctx.denied) if ctx.may else (),
            on_stop=() if ctx.planning else ctx.stop_hook,
            warn_subjects=not ctx.planning,
            attribution=ctx.attribution,
            held=ctx.held,
        )
        argv += flags
        if ctx.model:
            argv += ["--model", ctx.model]
        if ctx.effort:
            argv += ["--effort", ctx.effort]
        if ctx.advisor:  # a hidden option; the CLI drops an advisor weaker than the model
            argv += ["--advisor", ctx.advisor]
        extra_argv, extra_env = wired(ctx.wirings)
        argv += extra_argv
        if ctx.system_prompt:
            argv += ["--append-system-prompt", ctx.system_prompt]
        servers = kit.turn_servers(ctx)
        if keep_own:  # a lead keeps using its own tools as without tool search
            servers[OWN_SERVER]["alwaysLoad"] = True
        brought = [name for name in servers if name != OWN_SERVER]
        private_files = {}
        if brought or (ctx.mcp is not None and ctx.mcp.private):
            if ctx.mcp_config is None:
                raise ValueError("a turn with MCP servers needs a path for its configuration")
            for name in brought:
                servers[name] = config_entry(servers[name])
            content = json.dumps({"mcpServers": servers})
            private_files[ctx.mcp_config] = content
            argv += ["--mcp-config", str(ctx.mcp_config)]
        elif servers:
            argv += ["--mcp-config", json.dumps({"mcpServers": servers})]
        if ctx.mcp:  # an agent that is not a lead: the messaging tools only
            names = (*kit.MESSAGING_TOOLS, *((kit.DESCRIBE_CHANGE,) if ctx.held else ()))
            own = (f"mcp__{OWN_SERVER}__{name}" for name in names)
            argv += ["--allowedTools", f"mcp__{OWN_SERVER}" if ctx.lead else ",".join(own)]
        if ctx.output_schema:
            argv += ["--json-schema", json.dumps(ctx.output_schema)]
        own_env = TASK_TOOLS_ENV if ctx.loadout.tools is None else {}
        stdin = ctx.prompt
        if canary or ctx.may:  # read only once the runner has seen the canary; or it may ask
            argv += ["--input-format", "stream-json"]
            stdin = stream_json_prompt(ctx.prompt)
        return Invocation(
            argv=argv,
            stdin=stdin,
            canary=None if hooks else canary,
            env={**extra_env, **own_env, **(NO_BACKGROUND_ENV if ctx.lead else {})},
            unset_env=PARENT_SESSION_ENV,
            private_files=private_files,
            # Plan mode itself refuses what changes something, and the planning goes on.
            asks=(ctx.may is not None and not ctx.planning) or bool(ctx.held),
            hooks=hooks,
        )

    @staticmethod
    def answer_ask(ask: Ask, allowed: bool, why: str = "") -> str:
        """The answer to a `can_use_tool` request (seen with Claude Code 2.1.330): allowed, the
        tool runs with its input as it was; refused with `interrupt`, the CLI ends the turn at
        once with an error result, which has the turn's cost, and the session can be resumed.
        With `why` the agent reads it as the call's result, and the turn goes on (2.1.358)."""
        reply: dict[str, Any] = {"behavior": "allow", "updatedInput": ask.input}
        if not allowed:
            reply = {"behavior": "deny", "message": why or ASKED, "interrupt": not why}
        response = {"subtype": "success", "request_id": ask.id, "response": reply}
        return json.dumps({"type": "control_response", "response": response}) + "\n"

    @staticmethod
    def tools_request() -> str:
        """Answered within milliseconds, also while the CLI waits for a permission (2.1.358)."""
        request = {"subtype": "mcp_status"}
        line = {"type": "control_request", "request_id": "orch-tools", "request": request}
        return json.dumps(line) + "\n"

    def stream(self) -> Stream:
        return Stream()

    def parse(self, line: str) -> list[Event]:
        return Stream().feed(line)

    def attach_command(self, agent: Agent) -> list[str]:
        return ["claude", "--resume", agent.session_id or ""]

    @staticmethod
    def lost_session(error: str) -> bool:
        """The CLI's error for `--resume` of a session it does not have (it deletes a session
        after `cleanupPeriodDays`, 30 by default); seen with Claude Code 2.1.330."""
        return "No conversation found with session ID" in error

    @staticmethod
    def compact_prompt(instructions: str | None) -> str:
        """The CLI's own `/compact [instructions]`, on one line. It works only without
        `--disable-slash-commands` (with it the CLI answers "/compact isn't available in
        this environment." without compacting) and keeps the session id; its result is
        empty, with `num_turns: 0` (verified with Claude Code 2.1.322)."""
        words = " ".join((instructions or "").split())
        return f"/compact {words}" if words else "/compact"


STOP_SECONDS = 7200  # the CLI ends a Stop hook that takes longer: a test suite may take long
ASKED = "The owner is asked first; the turn stops here."
SHELL_TOOL = "Bash"
EDIT_TOOLS = {  # tool -> the name of its path in the input
    "Edit": "file_path",
    "MultiEdit": "file_path",
    "Write": "file_path",
    "NotebookEdit": "notebook_path",
}
# How the result of an MCP server's tool begins when its sign-in ran out and can't be renewed (seen
# with Claude Code 2.1.358). The turn itself ends as a success.
SIGN_IN_AGAIN = re.compile(r'(?:Error: )?MCP server "([^"]+)" needs you to sign in')
EXIT_CODE = re.compile(r"(?:Error: )?Exit code (\d+)")  # how a failed command's result begins


class Stream(kit.JsonLines):
    """The events of Claude Code's `stream-json` output."""

    def __init__(self) -> None:
        self.created: dict[str, str] = {}  # TaskCreate calls without a result: id -> the subject
        self.shell_calls: set[Any] = set()  # their ids
        self.edit_calls: dict[Any, str] = {}  # id -> the file's path
        self.server_calls: dict[Any, str] = {}  # calls to an MCP server's tools: id -> the server

    def on_json(self, data: dict) -> list[Event]:
        kind = data.get("type")
        if kind == "system" and data.get("subtype") == "init":
            session = Event("session", session_id=data.get("session_id"), model=data.get("model"))
            session.mcp = server_statuses(data)
            return [session]
        if kind == "system" and data.get("subtype") == "compact_boundary":
            return self._compaction(data)
        if kind == "control_request":
            # Any other request of the CLI's gets a refusal too: it would wait for its answer.
            asked = data.get("request")
            asked = asked if isinstance(asked, dict) else {}
            if asked.get("subtype") == "hook_callback":
                call = HookCall(
                    str(data.get("request_id")), str(asked.get("callback_id")), asked.get("input")
                )
                return [Event(HOOK_CALL, hook=call)]
            tool = str(asked.get("tool_name") or asked.get("subtype"))
            return [Event(ASK, ask=Ask.of(tool, asked.get("input"), data.get("request_id")))]
        if kind == "control_response":
            reply = data.get("response")
            if isinstance(reply, dict) and reply.get("request_id") == OPENING:
                return [Event(HOOKS_TAKEN, is_error=reply.get("subtype") != "success")]
            offered = offered_tools(data)
            return [] if offered is None else [Event(MCP_TOOLS, offered=offered)]
        if kind == "assistant":
            return [*self._context(data), *self._content(data), *self._tasks(data)]
        if kind == "user":
            return [*self._tool_results(data), *self._tasks_created(data)]
        if kind == "result":
            failed = bool(data.get("is_error")) or data.get("subtype") != "success"
            text = data.get("result") or ""
            if failed and not text:
                text = "; ".join(data.get("errors") or []) or data.get("subtype", "error")
            usage = self._usage(data)
            origin = data.get("origin")
            # A turn the CLI took for a background task notification (after its answer, or
            # on resume for a task the previous process left behind) has an origin.
            by_notification = isinstance(origin, dict) and origin.get("kind") == "task-notification"
            return [
                Event(
                    NOTIFICATION_RESULT if by_notification else "result",
                    text,
                    session_id=data.get("session_id"),
                    cost_usd=usage.cost_usd if usage else data.get("total_cost_usd"),
                    is_error=failed,
                    structured=data.get("structured_output"),
                    usage=usage,
                    windows=self._windows(data),
                )
            ]
        return []

    @staticmethod
    def _context(data: dict) -> list[Event]:
        """The conversation's size as of one model request: what the request sent (input,
        cache read, cache write) by the main chain. A subagent's messages (with a
        `parent_tool_use_id`) and the CLI's synthetic ones (all-zero usage) say nothing
        about it. `result.usage` is no measure: it sums every request of the turn.
        Verified with Claude Code 2.1.322 against its own `/context`."""
        message = data.get("message")
        if data.get("parent_tool_use_id") or not isinstance(message, dict):
            return []
        usage, model = message.get("usage"), message.get("model")
        if not isinstance(usage, dict) or model == "<synthetic>":
            return []
        keys = ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens")
        tokens = sum(int(usage.get(key) or 0) for key in keys)
        if not tokens:
            return []
        return [Event("context", usage=Usage(context_tokens=tokens, model=model))]

    @staticmethod
    def _compaction(data: dict) -> list[Event]:
        """`compact_boundary`: the conversation was replaced by a summary, by `/compact`
        (trigger `manual`) or by the CLI on its own (`auto`, possibly in mid-turn)."""
        meta = data.get("compact_metadata")
        meta = meta if isinstance(meta, dict) else {}
        trigger = meta.get("trigger") if isinstance(meta.get("trigger"), str) else None
        pre, post = meta.get("pre_tokens"), meta.get("post_tokens")
        pre = pre if isinstance(pre, int) else None
        post = post if isinstance(post, int) else None
        usage = Usage(
            compact_trigger=trigger or "unknown", compact_pre_tokens=pre, compact_post_tokens=post
        )
        return [Event("compact", compaction_text(usage), usage=usage)]

    @staticmethod
    def _windows(data: dict) -> dict[str, int]:
        """The context window per model (`contextWindow`); the same for every Claude model
        so far (1M), and not the auto-compaction point, which lies 33k below it."""
        windows = {}
        for key in ("modelUsage", "model_usage_since_last_result"):
            per_model = data.get(key)
            for model, entry in per_model.items() if isinstance(per_model, dict) else ():
                window = entry.get("contextWindow") if isinstance(entry, dict) else None
                if isinstance(window, int) and window > 0:
                    windows[model] = window
        return windows

    @staticmethod
    def _usage(data: dict) -> Usage | None:
        """Tokens and cost of this invocation, summed over every model it used.

        On a resumed session `total_cost_usd` and `modelUsage` are totals for the whole
        session, while `model_usage_since_last_result` covers only this invocation (verified
        with Claude Code 2.1.322). `usage` is per invocation too but counts only the main
        model, not subagents or auxiliary models, so it would not match the cost.
        """
        per_model = data.get("model_usage_since_last_result")
        cumulative = not isinstance(per_model, dict)
        if cumulative:  # older CLIs: only the session totals
            per_model = data.get("modelUsage")
        if not isinstance(per_model, dict):
            cost = data.get("total_cost_usd")
            return None if cost is None else Usage(cost_usd=cost, cumulative=True)
        entries = [entry for entry in per_model.values() if isinstance(entry, dict)]

        def total(key: str) -> int:
            return sum(int(entry.get(key) or 0) for entry in entries)

        costs = [entry["costUSD"] for entry in entries if entry.get("costUSD") is not None]
        if not costs and cumulative:
            costs = [data["total_cost_usd"]] if data.get("total_cost_usd") is not None else []
        return Usage(
            input_tokens=total("inputTokens"),
            output_tokens=total("outputTokens"),
            cache_read_tokens=total("cacheReadInputTokens"),
            cache_creation_tokens=total("cacheCreationInputTokens"),
            cost_usd=sum(costs) if costs else None,
            model=next(iter(per_model)) if len(per_model) == 1 else None,
            cumulative=cumulative,
        )

    def _content(self, data: dict) -> list[Event]:
        events = []
        prefix = "[subagent] " if data.get("parent_tool_use_id") else ""
        for block in data.get("message", {}).get("content", []):
            if block.get("type") == "text" and block.get("text", "").strip():
                events.append(Event("text", prefix + block["text"]))
            elif block.get("type") == "tool_use":
                given = block.get("input")
                call = ToolCall(str(block.get("name")), given, block.get("id"))
                path = EDIT_TOOLS.get(call.name) if isinstance(given, dict) else None
                if call.name == SHELL_TOOL:
                    self.shell_calls.add(call.id)
                elif call.name.startswith("mcp__"):
                    self.server_calls[call.id] = call.name.split("__")[1]
                elif path and isinstance(given.get(path), str):
                    self.edit_calls[call.id] = given[path]
                events.append(
                    Event("tool", f"{prefix}{block.get('name')} {brief(given)}", call=call)
                )
                skill = given.get("skill") if isinstance(given, dict) else None
                if block.get("name") == "Skill" and isinstance(skill, str) and not prefix:
                    events.append(Event("skill", skill))  # which skills an agent invoked
        return events

    def _tasks(self, data: dict) -> list[Event]:
        """What the main chain's calls do to its task list (a subagent has its own). A new task
        waits for its result, which has its number. TodoWrite: the whole list, which the CLI
        offers instead with CLAUDE_CODE_ENABLE_TASKS=0."""
        events: list[Event] = []
        if data.get("parent_tool_use_id"):
            return events
        for block in data.get("message", {}).get("content", []):
            given = block.get("input") if block.get("type") == "tool_use" else None
            if not isinstance(given, dict):
                continue
            name = block.get("name")
            if name == "TaskCreate" and isinstance(given.get("subject"), str):
                self.created[str(block.get("id"))] = given["subject"]
            elif name == "TaskUpdate":  # the CLI takes the other names of the id too
                key = given.get("taskId") or given.get("task_id") or given.get("id")
                task = {"id": key, "content": given.get("subject"), "status": given.get("status")}
                events += kit.checklist([task], merge=True) if key else []
            elif name == "TodoWrite":
                events += kit.checklist(given.get("todos"))
        return events

    def _tasks_created(self, data: dict) -> list[Event]:
        events: list[Event] = []
        content = data.get("message", {}).get("content", [])
        for block in content if isinstance(content, list) else []:
            subject = self.created.pop(str(block.get("tool_use_id")), None)
            number = TASK_CREATED.match(tool_output(block.get("content")) or "")
            if subject and number:
                task = {"id": number.group(1), "content": subject, "status": "pending"}
                events += kit.checklist([task], merge=True)
        return events

    def _tool_results(self, data: dict) -> list[Event]:
        events = []
        content = data.get("message", {}).get("content", [])
        blocks = [
            block
            for block in (content if isinstance(content, list) else [])
            if block.get("type") == "tool_result"
        ]
        # The tool's own output, structured; it says nothing of whose it is among several.
        found = data.get("tool_use_result") if len(blocks) == 1 else None
        found = found if isinstance(found, dict) else {}
        for block in blocks:
            content, failed = block.get("content"), bool(block.get("is_error"))
            call = ToolCall(id=block.get("tool_use_id"), ok=not failed, output=tool_output(content))
            if call.id in self.shell_calls:
                self._command_ended(call, found)
            elif call.id in self.edit_calls and not failed and not found.get("staged"):
                call.edits = [file_edit(self.edit_calls[call.id], found)]
            if failed:
                events.append(Event("tool_result", "error: " + brief(content), call=call))
                # Only of itself: what a service answers says nothing about another one.
                asks = SIGN_IN_AGAIN.match((call.output or "").strip())
                if asks and asks.group(1) == self.server_calls.get(call.id):
                    events.append(Event(SIGN_IN, asks.group(1)))
            elif call.id:
                events.append(Event(TOOL_DONE, call=call))
        return events

    @staticmethod
    def _command_ended(call: ToolCall, found: dict) -> None:
        """A failed command's exit code begins its output. One that succeeded exited with 0,
        unless the CLI explains its code or left it running in the background."""
        if not call.ok:
            code = EXIT_CODE.match(call.output or "")
            call.exit_code = int(code.group(1)) if code else None
        elif found.get("backgroundTaskId"):
            call.ok = None
        elif "stdout" in found and not found.get("returnCodeInterpretation"):
            call.exit_code = None if found.get("interrupted") else 0


def file_edit(path: str, found: dict) -> FileEdit:
    """What an edit changed, from the `tool_use_result` of Write (`content`) or Edit (`oldString`,
    `newString`, `replaceAll`), both with `originalFile` (null: a new file, or left out for its
    size) and `structuredPatch`, whose tabs may be spaces: it is used only without the texts.
    Seen in Claude Code 2.1.330."""
    edit = FileEdit(path)
    before, after = found.get("originalFile"), found.get("content")
    old, new = found.get("oldString"), found.get("newString")
    created = found.get("type") == "create" or old == ""
    if isinstance(old, str) and isinstance(new, str) and old in (before or ""):
        if old and not new and not old.endswith("\n") and f"{old}\n" in before:
            old += "\n"  # the CLI deletes the line break with the text
        after = (before or "").replace(old, new, -1 if found.get("replaceAll") else 1)
    if isinstance(after, str) and (isinstance(before, str) or created):
        edit.texts = (before, after)
        return edit
    patch = found.get("structuredPatch")
    try:
        lines = [
            line
            for hunk in (patch if isinstance(patch, list) else [])
            for line in (
                f"@@ -{hunk['oldStart']},{hunk['oldLines']}"
                f" +{hunk['newStart']},{hunk['newLines']} @@",
                *hunk["lines"],
            )
        ]
    except KeyError, TypeError:
        lines = []
    edit.diff = "".join(f"{line}\n" for line in lines) or None
    return edit
