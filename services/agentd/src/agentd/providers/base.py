"""The provider contract: how one coding-agent CLI is launched and how its output is read.

Adding an agent (Cursor, opencode, ...) means implementing this protocol and registering
the class in providers/__init__.py. Nothing else in the orchestrator knows provider details.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol

from .. import permissions
from ..loadout import Loadout
from ..models import (  # noqa: F401 (for the providers)
    ASK,
    CHECKLIST,
    DONE,
    IN_PROGRESS,
    PENDING,
    REMOVED,
    TOOL_DONE,
    Agent,
    Ask,
    Checklist,
    Event,
    FileEdit,
    Step,
    ToolCall,
    Usage,
)
from ..redact import redact
from .stream_hooks import StreamHooks

# Event kind of a result the CLI produced on its own rather than in answer to the prompt:
# a background command it had started ended (or, on resume, was found stopped) and it took
# another turn to report that. The runner counts it as a result, but it does not end a
# lead's turn the way the answer to the prompt does.
NOTIFICATION_RESULT = "notification_result"

# The file of a turn's scratch directory (RunContext.scratch) that the CLI's stderr goes to: a
# provider whose CLI tells only there why it stopped may read it as the stream ends.
STDERR_FILE = "stderr.log"


@dataclass
class McpServer:
    """The orchestrator's own MCP server, handed to agents that may run sub-agents."""

    command: str
    args: list[str]
    env: dict[str, str]
    # Its environment holds a secret: a provider passes its entry only in a private file,
    # never on the command line, where ps shows it.
    private: bool = False


@dataclass(frozen=True)
class Wiring:
    """What one capability (capabilities.py) adds to one provider's turn: arguments and
    environment variables. Each provider decides where the arguments go on its command
    line; the environment is set for the CLI's process. `mcp_tools`: what it adds brings
    MCP tools (Claude in Chrome's browser tools do), which a provider may load on demand
    rather than with every request (Claude: tool search, loadout `tool_search`).
    `mcp_servers`: MCP servers it brings, name -> the server's entry as Claude Code's
    `mcpServers` takes it (mcp.Server.entry), which the provider adds to the turn's MCP
    configuration. A plain mapping like `env`: wirings are compared, never hashed."""

    argv: tuple[str, ...] = ()
    env: Mapping[str, str] = field(default_factory=dict)
    mcp_tools: bool = False
    mcp_servers: Mapping[str, Mapping[str, Any]] = field(default_factory=dict)


@dataclass(frozen=True)
class Support:
    """How one provider carries a capability: `on` when the agent's turn has it, `off`
    when it does not (e.g. to keep the user's own default of the CLI away from agents)."""

    on: Wiring
    off: Wiring = Wiring()


def wired(wirings: Sequence[Wiring]) -> tuple[list[str], dict[str, str]]:
    """The arguments and environment of a turn's wirings, in order (a later one wins)."""
    argv: list[str] = []
    env: dict[str, str] = {}
    for wiring in wirings:
        argv += wiring.argv
        env.update(wiring.env)
    return argv, env


def wired_servers(wirings: Sequence[Wiring]) -> dict[str, Mapping[str, Any]]:
    """The MCP servers of a turn's wirings, name -> entry, in order (a later one wins: two
    wirings naming one server give it once, as the last says)."""
    servers: dict[str, Mapping[str, Any]] = {}
    for wiring in wirings:
        servers.update(wiring.mcp_servers)
    return servers


# `${NAME}`, or `${NAME:-default}` (a default: the name need not be set), as Claude Code
# expands them in an MCP server's entry.
REFERENCE = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)(:-[^}]*)?\}")


def server_references(entry: Mapping[str, Any]) -> list[str]:
    """The variables an MCP server's entry needs set, in order, once each: the `${NAME}`
    references without a default in its command, args, env values, URL and header values."""
    texts: list[Any] = [entry.get("command"), entry.get("url")]
    texts += list(entry.get("args") or ())
    for key in ("env", "headers"):
        values = entry.get(key)
        texts += list(values.values()) if isinstance(values, Mapping) else []
    found = [
        match.group(1)
        for text in texts
        if isinstance(text, str)
        for match in REFERENCE.finditer(text)
        if match.group(2) is None
    ]
    return list(dict.fromkeys(found))


@dataclass(frozen=True)
class Planning:
    """A turn of an agent in plan review (plans.py): it runs in plan mode, and its
    ExitPlanMode hands the plan over (plan_guard.py)."""

    agent_id: str
    plans_dir: Path  # the task folder's plans directory, absolute
    setting: str  # the same as Claude Code's `plansDirectory` takes it
    record: Path  # where plan_guard writes the path of a submitted plan


@dataclass
class RunContext:
    agent: Agent
    prompt: str
    system_prompt: str
    scratch: Path  # per-run directory for files the CLI needs (schemas, configs)
    # The agent's identity section (in system_prompt too), for a CLI that gets the system
    # prompt on a session's first turn only (kit.with_role_prefix).
    identity: str = ""
    # False: the CLI's own attribution of commits and pull requests is turned off for the turn,
    # where it has a switch (the setting `attribution`); True leaves it as the user has it.
    attribution: bool = True
    mcp: McpServer | None = None
    lead: bool = False  # the role runs sub-agents and must stay reachable between turns
    output_schema: dict[str, Any] | None = None
    model: str | None = None  # resolved from the agent and the settings
    effort: str | None = None
    advisor: str | None = None  # Claude's advisor tool model; other providers ignore it
    writable_dirs: list[str] = field(default_factory=list)  # beyond the cwd, e.g. the shared .git
    loadout: Loadout = field(default_factory=Loadout)  # the default restricts nothing
    # A compaction turn (Codex): have the CLI compact once the conversation exceeds this
    # many tokens, which is below its current size.
    compact_below: int | None = None
    # What the turn's capabilities add (capabilities.resolve); a provider places each
    # wiring's argv on its command line and its env in the CLI's environment. A provider
    # that ignores them gets none of the capabilities.
    wirings: tuple[Wiring, ...] = ()
    # Where the turn's MCP configuration goes when it has MCP servers from its wirings
    # (Claude: a file, see Invocation.private_files); None: the caller writes no file.
    mcp_config: Path | None = None
    # The skills to hide from an agent whose skills are routed (skill_routing.py; the routed
    # ones are in its system prompt); empty: no routing. Claude hides them; others ignore it.
    hidden_skills: tuple[str, ...] = ()
    # A planning turn (plans.py); a provider without `reviews_plans` is never given one.
    planning: Planning | None = None
    # The task's workflow has its lead commit and the agent shares the lead's worktree
    # (task_workflow.commits_refused): its commits are refused, on a provider that can.
    no_commit: bool = False
    # The command of a hook that runs as the turn ends, and may have it go on (core/done_stop.py);
    # Claude Code runs it, other providers ignore it.
    stop_hook: tuple[str, ...] = ()
    # What the agent may do without asking (permissions.py), from its chat's automation profile:
    # the provider gives its program the mode nearest to it, unless the agent has one of its own
    # (Agent.permission), and in either case the deny list. None: the provider's default mode
    # and no deny list (a caller that is no agent's turn).
    may: str | None = None
    # The shell commands the owner allowed in the chat, for a program that cannot ask in mid-turn
    # (it refuses, and the runner asks): allowed beside the level.
    allowed_commands: tuple[str, ...] = ()
    # The connections of the turn (connection_access.py): the MCP servers each of whose calls the program
    # asks for first, whatever its mode and its own rules allow. A provider that takes MCP servers
    # from capabilities holds them (Invocation.asks), or the turn is refused.
    held: tuple[str, ...] = ()
    # The project's release branches (branch_flow.py), which no agent pushes to.
    protected_branches: tuple[str, ...] = ()

    @property
    def denied(self) -> tuple[str, ...]:
        """The turn's deny list: everyone's, and the pushes to a protected branch."""
        own = [each for name in self.protected_branches for each in permissions.pushes_to(name)]
        return (*permissions.DENIED, *own)


@dataclass(frozen=True)
class QuickTurn:
    """How a provider runs a small question of cuadrilla's own, such as a chat's title
    (core/chat_titles.py): on a cheap model of its own, changing nothing. `model`: its name; or,
    when the account decides which there are, what finds one, given the chat's model (None: not
    known), which may run the CLI, and gives None when there is none. `effort`: None for a model
    that takes none. `permission`: the mode (Agent.permission) in which it changes nothing."""

    model: str | Callable[[str | None], str | None]
    effort: str | None
    permission: str


@dataclass
class Invocation:
    argv: list[str]
    stdin: str
    env: dict[str, str] = field(default_factory=dict)
    unset_env: list[str] = field(default_factory=list)
    # A file the CLI creates (SessionStart hook) as proof that its hooks run; the runner
    # sends stdin only after it appears, otherwise it relaunches without `memory`.
    canary: Path | None = None
    # Files only the CLI may read, path -> content: the runner writes each as the CLI
    # starts (mode 0600, created so, in config.private_dir) and removes it when the turn
    # ends, however it ends. Their content is never logged or shown.
    private_files: dict[Path, str] = field(default_factory=dict)
    # Info lines the runner logs for the turn, e.g. a setting the CLI cannot take.
    notes: list[str] = field(default_factory=list)
    # The CLI asks for approval on its stream and waits for the answer on stdin (Provider.
    # answer_ask): the runner keeps stdin open until the turn's result.
    asks: bool = False
    # cuadrilla's hooks, which the runner gives and runs on the stream, in a turn where nobody
    # else's may run (RunContext.held); then there is no `canary`.
    hooks: StreamHooks | None = None


class TurnStream(Protocol):
    """Reads one turn's output stream: a provider's `stream()` gives a new one per turn, so
    it may keep state from line to line and report once the stream has ended."""

    def feed(self, line: str) -> list[Event]:
        """The events of one line of the CLI's output."""
        ...

    def finish(self, exit_code: int) -> list[Event]:
        """The events once the output has ended, with the CLI's exit code. On a lead's turn
        whose CLI the runner ended after its answer the code is 0, which cannot be told
        apart from a clean exit."""
        ...


class Provider(Protocol):
    name: str
    efforts: tuple[str, ...]  # reasoning-effort levels the CLI accepts

    def models(self) -> Sequence[str | tuple[str, str] | tuple[str, str, str | None]]:
        """Models worth offering in a picker: names, (value for the CLI, label) pairs, or
        (value, label, vendor), the vendor being who the model comes from (`deepseek`).

        Any other name is still accepted. A provider whose list is a stand-in may say so in
        an optional `models_note` attribute (read after this call).
        """
        ...

    def invocation(self, ctx: RunContext) -> Invocation:
        """Command line for one headless turn; resumes agent.session_id when it is set."""
        ...

    def parse(self, line: str) -> list[Event]:
        """Translate one line of the CLI's output stream into normalised events."""
        ...

    def attach_command(self, agent: Agent) -> list[str]:
        """Interactive command a person can run to take over the agent's conversation."""
        ...

    # Optional self-description, looked up with getattr (a plugin may leave all of it out):
    #   label: str                      the name people read ("Claude Code"); default: name
    #   description: str                one line on what it is and how it is run; default ""
    #   executable: str | None          the CLI's command name, checked by the `providers` command;
    #                                   None (default): not checked, its status is unknown
    #   version_args: tuple[str, ...]   what the check runs; default ("--version",)
    #   login_args: tuple[str, ...] | None
    #                                   a command that exits non-zero when not logged in; it
    #                                   must be offline and never prompt. None (default): the
    #                                   login is not checked
    #   logged_in(output: str) -> bool | str | None
    #                                   reads the output of `login_args` too: False: not
    #                                   logged in; a text: none listed, but a login it does
    #                                   not list may work (`unknown`, the text the reason);
    #                                   None: it cannot tell (login not checked). Without
    #                                   `login_args` it gets "" and reads the CLI's settings
    #                                   itself, never a secret
    #   reports_cost: bool | None       whether its turns report a cost; None: not said
    #   role_prompt: str | None         "every_turn" or "first_turn": when it gets the role
    #                                   prompt; None: not said
    #   limits: tuple[str, ...]         what it does not support, one phrase each
    #   model_vendor: str | None        the vendor of the models that name none in `models()`;
    #                                   None (default): not said
    #
    # Optional behaviour, looked up with getattr:
    #   compact_prompt(instructions: str | None) -> str
    #       The prompt of a turn that compacts the conversation (Orchestrator.compact); the
    #       runner passes it as is. Raises ValueError for instructions it cannot take.
    #       A provider without it cannot compact.
    #   compact_needs_size: bool
    #       True: a compaction turn needs the conversation's current size (compact_below).
    #   context_after(session_id: str, since: str) -> Usage | None
    #       The conversation's size (Usage.context_*) and a compaction since `since` (an
    #       ISO time; Usage.compact_*) when the output stream does not report them; read
    #       after the turn, best effort.
    #   resumes: bool
    #       False: it cannot continue a session. Every turn after an agent's first then starts
    #       from a summary of the chat's record (record.summary). Default True.
    #   session_gone(agent: Agent) -> bool
    #       Whether the session the agent would resume is known not to exist any more, read
    #       before a turn: for a CLI that starts a new one without a word. False when it
    #       cannot tell. The turn then starts a new session from the summary.
    #   lost_session(error: str) -> bool
    #       Whether a turn that failed with `error` did so because its session no longer
    #       exists: it then runs again in a new one, from the summary.
    #   failure(stderr: str) -> str | None
    #       Why a turn that ended without a result or an error event failed, read from the
    #       CLI's stderr; None: nothing to say. Default: the end of the stderr as it is.
    #   stream() -> TurnStream
    #       A new reader for one turn's output (kit.JsonLines is one). Default: each line
    #       through `parse`, nothing at the end of the stream (turn_stream).
    #
    # Optional facts, looked up with getattr:
    #   credit: kit.Credit              how its agents credit the CLI (pull requests, commit
    #                                   trailers); none: no attribution section
    #   cache_effect: dict[str, str]    what changing "model" or "effort" does to the prompt
    #                                   cache ("restarts", "may restart", "keeps"); default:
    #                                   "may restart" for both
    #   config_env: tuple[str, ...]     variables that locate the CLI's configuration home,
    #                                   passed on to what starts more turns; default ()
    #   reports_context: bool | None    whether its turns report the conversation's size;
    #                                   None: not said
    #   carries_mcp_servers: bool       whether it takes MCP servers from capabilities and asks
    #                                   before each of their calls (RunContext.held), which needs
    #                                   `answer_ask`; default False
    #   enforces_ownership: bool        whether it confines an agent's edits to its owned
    #                                   paths (ownership_guard.py); default False, and an
    #                                   agent with owned paths cannot run on it
    #   claude_skills: bool             whether it reads Claude Code's skill frontmatter, so
    #                                   a routed vendored skill comes with its set's
    #                                   [claude.<skill>] overlay (skill_routing.preload);
    #                                   default False
    #   answer_ask(ask: Ask, allowed: bool, why: str = "") -> str
    #                                   the stdin line that answers a request of a turn whose
    #                                   Invocation has `asks`; refused, the CLI ends the turn, or
    #                                   with `why` tells the agent that and goes on
    #   tools_request() -> str          the stdin line that asks what tools the turn's MCP
    #                                   servers offer, answered with an `mcp_tools` event; none:
    #                                   no tool of theirs is known to only look things up
    #   quick_turn: QuickTurn | None    how it runs a small question on a cheap model; None
    #                                   (default): it gets none, and its chats keep their first
    #                                   line as the title
    #   min_version: tuple[int, ...]    the oldest CLI version it supports; none: any
    # Invocation.notes (default empty) holds info lines the runner logs for the turn.


class ParsedLines:
    """The turn stream of a provider without `stream()`: each line through its `parse`."""

    def __init__(self, provider: Provider) -> None:
        self.provider = provider

    def feed(self, line: str) -> list[Event]:
        return self.provider.parse(line)

    def finish(self, exit_code: int) -> list[Event]:
        return []


def turn_stream(provider: Provider) -> TurnStream:
    """A new reader for one turn of `provider`: its own `stream()`, or ParsedLines."""
    stream = getattr(provider, "stream", None)
    return stream() if stream is not None else ParsedLines(provider)


def model_choices(provider: Provider) -> dict[str, Any]:
    """A provider's picker list as {"models": [{"value", "label", "vendor"}], "models_note"}:
    the same shape for every provider."""
    vendor = getattr(provider, "model_vendor", None)
    models = []
    for model in provider.models():
        value, label, *own = (model, model) if isinstance(model, str) else model
        models.append({"value": value, "label": label, "vendor": own[0] if own else vendor})
    return {"models": models, "models_note": getattr(provider, "models_note", None)}


def tool_output(content: Any) -> str | None:
    """A tool's result as text: a string, the texts of a list of content blocks, else JSON."""
    if content is None or isinstance(content, str):
        return content
    if isinstance(content, list):
        texts = [b.get("text") for b in content if isinstance(b, dict)]
        if texts and all(isinstance(text, str) for text in texts):
            return "\n".join(texts)
    return json.dumps(content, ensure_ascii=False, default=str)


def brief(value: Any, limit: int = 300) -> str:
    value = redact(value)  # before the cut: half a token matches no format
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, default=str)
    text = " ".join(text.split())
    return text if len(text) <= limit else text[:limit] + "…"
