"""MCP server (stdio) that exposes the orchestrator to an agent.

Every agent gets this server; one that is not a lead sees only the messaging tools
(MESSAGING_TOOLS). An agent's own identity arrives in ORCH_AGENT_ID: agents it spawns become
its children, and it is confined to its own project. The top-level orchestrator has no project (or no ORCH_AGENT_ID at all,
for the interactive `cuadrilla chat` session) and may act everywhere.
"""

from __future__ import annotations

import json
import os
from typing import Any

import anyio
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError, UnexpectedToolError

from . import board, capabilities, config, decisions, issues, messages, providers, roles
from .core.access import Caller
from .core.delivery import delivery_floor as _delivery_floor  # noqa: F401 (old import path)
from .core.delivery import wait_for_agents as _wait  # noqa: F401 (old import path)
from .providers.kit import DESCRIBE_CHANGE, MESSAGING_TOOLS
from .replies import clip, structured_page
from .service import (
    ORCHESTRATOR_ID,
    ConfirmAgents,
    Orchestrator,
    OrchestratorError,
    result_file,
    run_usage,
)

MAX_WAIT_SECONDS = 1800
WAIT_SECONDS = 120  # default wait_for_agents timeout
RESULT_CHARS = 4000  # result text (or structured output) per agent in one reply
EVENT_CHARS = 300  # text of one agent_log line
LOG_CHARS = 6000  # a whole agent_log reply
MAX_COMMITS = 20
MAX_STATUS = 30


# The SDK passes on the text of a ToolError only: any other exception a tool raises reaches
# the agent as a bare "Error executing tool <name>". A refusal (OrchestratorError, or a plain
# ValueError of a domain check) is meant for the caller, so it goes out as a ToolError with
# its reason; anything else, ValueError subclasses too (pydantic's ValidationError of the
# output conversion, JSONDecodeError, UnicodeDecodeError), still counts as a crash (logged
# with its traceback) but carries its type and message.
def _refusal(exc: BaseException) -> bool:
    return isinstance(exc, OrchestratorError) or type(exc) is ValueError


def _reason(exc: BaseException) -> str:
    return str(exc) or type(exc).__name__


class _Server(MCPServer):
    async def call_tool(self, name: str, arguments: dict[str, Any], context: Any = None) -> Any:
        try:
            return await super().call_tool(name, arguments, context)
        except UnexpectedToolError as exc:
            cause = exc.__cause__
            if cause is None or isinstance(cause, ToolError):
                raise
            if _refusal(cause):
                raise ToolError(f"{exc}: {_reason(cause)}") from cause
            raise UnexpectedToolError(f"{exc}: {type(cause).__name__}: {cause}") from cause


server = _Server(
    "orch",
    instructions=(
        f"Tools to run coding agents ({providers.builtin_labels()}) in git worktrees. Flow: "
        "spawn_agent / send_message (return at once) -> end your turn with a short status -> "
        "an automatic `[orch notification]` turn brings the results when your agents are "
        "done. Use `after` to chain agents that depend on each other."
    ),
)


def _orch() -> Orchestrator:
    return Orchestrator()


def _queued(
    orch: Orchestrator,
    agent_id: str,
    run_id: int,
    notify: str | None = None,
    note: str | None = None,
) -> dict[str, Any]:
    """The reply to a dispatch, led by `next`: what happens now. The caller is woken only
    when it is an agent and the target's parent; the interactive session never is. `note`
    (only when there is one): what choosing the agent's provider had to tell."""
    agent = orch.agent(agent_id)
    view = orch.view(agent)
    keys = ("id", "project", "role", "provider", "status", "branch", "cwd")
    caller = Caller.from_env(orch).id
    woken = notify and caller and agent.parent_id == caller
    reply = {
        "next": NEXT[notify] if woken else NEXT_UNNOTIFIED,
        **{key: view[key] for key in keys},
        "run_id": run_id,
    }
    return {**reply, "note": note} if note else reply


NEXT = {
    "each": "end your turn; an [orch notification] wakes you when this agent is done",
    "all": "end your turn; an [orch notification] wakes you when all your agents are done",
}
NEXT_UNNOTIFIED = "nothing will wake you: call wait_for_agents"


def _lean(name: str, *fields: str) -> None:
    """Drop the title and the default of new optional parameters from a tool's listed input
    schema, so that adding one costs every agent only `"field": {"type": …}`: not listed in
    "required", it stays optional. Validation uses the function's model, not this."""
    properties = server._tool_manager.get_tool(name).parameters["properties"]
    for field in fields:
        properties[field].pop("title", None)
        properties[field].pop("default", None)


@server.tool()
def list_projects() -> list[dict[str, Any]]:
    """List registered projects with the number of agents in each (archived ones not)."""
    orch = _orch()
    return [
        {
            **vars(project),
            "agents": orch.agent_count(project.name),
        }
        for project in Caller.from_env(orch).projects()
    ]


@server.tool()
def add_project(
    path: str, name: str | None = None, default_provider: str | None = None
) -> dict[str, Any]:
    """Register a git repository as a project. `path` may be any directory inside the repo,
    or a folder without Git.
    `default_provider`: a provider available here; default: the first available.
    """
    orch = _orch()
    if Caller.from_env(orch).scoped():
        raise OrchestratorError("only the top-level orchestrator registers projects")
    project = orch.add_project(path, name, default_provider)
    return {**vars(project), "note": orch.project_note(project)}


@server.tool()
def list_roles(project: str | None = None) -> list[dict[str, Any]]:
    """List the roles an agent can be spawned with (worker, reviewer, planner, ...)."""
    orch = _orch()
    access = Caller.from_env(orch)
    path = orch.project(access.project(project)).path if project or access.scoped() else None
    return [
        {"name": r.name, "description": r.description, "lead": r.lead, "worktree": r.worktree}
        for r in roles.available(path)
    ]


@server.tool()
def spawn_agent(
    task: str,
    project: str | None = None,
    name: str | None = None,
    role: str = "worker",
    provider: str | None = None,
    model: str | None = None,
    effort: str | None = None,
    worktree: bool | None = None,
    share_worktree_with: str | None = None,
    base: str | None = None,
    after: list[str] | None = None,
    output_schema: dict[str, Any] | None = None,
    freeform: bool = False,
    notify: str = "each",
    capabilities: str = "",
    owned_paths: str = "",
    skills: str = "",
    skill_tags: str = "",
    plan: bool = False,
    workflow: str = "",
    purpose: str = "",
) -> dict[str, Any]:
    """Start a new agent on a task. Returns immediately; end your turn, you are notified.

    task: the full, self-contained brief. The agent knows nothing else. It may embed
      `{{result:<agent-id>}}`, replaced by that agent's final answer when this agent starts
      (combine with `after`); text is cut at 4000 chars, `{{result:<agent-id>:full}}` is not.
    name: the job in 2 to 4 plain words, shown as is ("Fix home strip odds"), not a role or a
      code; the agent id (`<name>-xxxx`) and branch name come from it.
    purpose: what it is for, in one line, shown under its name.
    role: see list_roles. `lead` agents can spawn their own sub-agents.
    provider: any provider's name; default: the role's, else the project's.
    model, effort: leave unset to use the configured defaults for the agent's tier; set them
      only when the user asks or the task clearly needs a stronger or cheaper setting.
    capabilities: "chrome" adds one, "-chrome" drops it.
    worktree: own git worktree and branch (default for most roles) or the main checkout.
    share_worktree_with: agent id whose worktree to work in instead (review, test, fix).
    owned_paths: `src/api/,docs/x.md`: the only paths it may edit (Claude; relative).
    skills, skill_tags: `a,b`: skills by name, by tag; it then gets only its slice's skills.
    plan: it plans first, and you review the plan (review_plan; Claude).
    workflow: a lead's, by name (default: its task's, else the repo's).
    base: branch/ref, or an agent id whose branch to start from; default is the project's
      base branch.
    after: agent ids (or run ids) that must finish successfully first. If one fails, this
      agent is skipped.
    output_schema: JSON Schema; the final answer is then returned as `structured` data.
      Default: the role's compact schema, if it has one; `freeform` for a prose answer.
    notify: `each` wakes you when this agent is done, `all` once every agent you sent work
      to is. The reply's `next` tells you whether you will be woken.
    """
    orch = _orch()
    access = Caller.from_env(orch)
    caller = access.agent()
    agent, run = orch.spawn(
        access.project(project),
        task,
        name=name,
        role=role,
        provider=provider,
        model=model,
        effort=effort,
        worktree=worktree,
        share_with=share_worktree_with and access.own(share_worktree_with),
        base=base,
        after=after,
        output_schema=output_schema,
        role_schema=not freeform,
        parent_id=caller.id if caller else None,
        sender=caller.id if caller else None,
        notify=notify,
        capabilities=_granted(capabilities),
        granter=caller,
        owned_paths=_owned(owned_paths),
        skills=_names(skills),
        skill_tags=_names(skill_tags),
        plan=plan,
        workflow=workflow or None,
        purpose=purpose or None,
    )
    reply = _queued(orch, agent.id, run.id, notify, agent.provider_note)
    return {**reply, "skills": json.loads(agent.skills)} if agent.skills is not None else reply


@server.tool()
def make_agent(
    instructions: str,
    task: str,
    name: str | None = None,
    model: str | None = None,
    effort: str | None = None,
    after: list[str] | None = None,
    owned_paths: str = "",
    notify: str = "each",
    purpose: str = "",
) -> dict[str, Any]:
    """Start an agent you make yourself, on your own program and with no more access than you.

    instructions: what the agent is and how it works, in place of a saved role. The user can
      read them in the chat.
    The rest as in spawn_agent, which starts the saved roles.
    """
    orch = _orch()
    access = Caller.from_env(orch)
    caller = access.agent()
    if caller is None:
        raise OrchestratorError("only the lead of a workflow's step makes agents of its own")
    agent, run = orch.spawn(
        access.project(None),
        task,
        name=name,
        model=model,
        effort=effort,
        after=after,
        role_schema=True,
        parent_id=caller.id,
        sender=caller.id,
        notify=notify,
        granter=caller,
        owned_paths=_owned(owned_paths),
        instructions=instructions,
        purpose=purpose or None,
    )
    return _queued(orch, agent.id, run.id, notify, agent.provider_note)


def _names(text: str) -> list[str] | None:
    """`a,b` as a list of the non-empty names; None when there are none."""
    return [name.strip() for name in text.split(",") if name.strip()] or None


def _owned(text: str) -> list[str] | None:
    """`src/api/,docs/api.md` as a list; None when empty. A text of separators only is an
    empty list, which create_agent refuses, so it never means "no restriction"."""
    if not text:
        return None
    return [path.strip() for path in text.split(",") if path.strip()]


def _granted(text: str) -> dict[str, bool]:
    """`chrome,-other` as the changes it makes to an agent's own capabilities."""
    try:
        return capabilities.parse(text or "")
    except ValueError as exc:
        raise OrchestratorError(str(exc)) from None


@server.tool()
def ask_project_lead(
    project: str, message: str, notify: str = "each", provider: str | None = None
) -> dict[str, Any]:
    """Send a message to a project's lead agent, creating it on first use.

    The lead works in the project's main checkout, keeps one long conversation about the
    project and can plan work and run its own worker agents. Returns immediately.
    `notify` as in spawn_agent. `provider`: the new lead's, as in spawn_agent (default: the
    project's); an existing lead keeps its own (`note`).
    """
    orch = _orch()
    access = Caller.from_env(orch)
    if access.scoped():
        raise OrchestratorError("only the top-level orchestrator talks to project leads")
    lead = orch.lead(project, adopt=access.sender(), provider=provider)
    run = orch.send(lead.id, message, sender=access.sender(), notify=notify)
    return _queued(orch, lead.id, run.id, notify, lead.provider_note)


@server.tool()
def send_message(
    agent_id: str,
    message: str,
    after: list[str] | None = None,
    output_schema: dict[str, Any] | None = None,
    freeform: bool = False,
    notify: str = "each",
    capabilities: str = "",
) -> dict[str, Any]:
    """Send a follow-up to an existing agent; it continues its conversation with full memory.

    Messages to a busy agent queue up and run in order. Returns immediately.
    `output_schema`/`freeform`/`notify`/`capabilities` as in spawn_agent; capabilities stay.
    """
    orch = _orch()
    access = Caller.from_env(orch)
    run = orch.send(
        access.own(agent_id),
        message,
        after,
        output_schema,
        not freeform,
        sender=access.sender(),
        notify=notify,
        capabilities=_granted(capabilities),
        granter=access.agent(),
    )
    return _queued(orch, agent_id, run.id, notify)


@server.tool()
def withdraw_message(run_id: int, replacement: str | None = None) -> dict[str, Any]:
    """Withdraw a message you sent (its `run_id`) that has not started, or with
    `replacement` replace its text. Refused once it has started."""
    orch = _orch()
    sender = Caller.from_env(orch).acts_as()  # the interactive session may act on any run
    if replacement is None:
        run = orch.withdraw(run_id, sender)
        return {"withdrawn": run.id, "agent_id": run.agent_id}
    run = orch.replace_message(run_id, replacement, sender)
    return {"replaced": run.id, "agent_id": run.agent_id}


@server.tool()
async def wait_for_agents(
    agent_ids: list[str], timeout_seconds: int = WAIT_SECONDS, result_chars: int = RESULT_CHARS
) -> dict[str, Any]:
    """Block until the agents and their sub-agents are idle, then return their new results.

    Only for a result needed in this turn within minutes; otherwise end the turn and get
    notified. `finished: false`: statuses only (timeout, or a message waits for you: then
    end the turn). Each result comes once per caller (notifications count; repeats are
    `already_delivered`), an agent's texts cut at `result_chars` (0: no limit).
    """
    orch = _orch()
    access = Caller.from_env(orch)
    ids = [access.own(agent_id) for agent_id in agent_ids]
    if caller := access.agent():
        above = orch.lineage(caller.id)
        if inside := [agent_id for agent_id in ids if agent_id in above]:
            raise OrchestratorError(
                f"cannot wait for {', '.join(inside)}: yourself or an agent above you"
                " (it waits for you); end your turn instead"
            )
    timeout = max(1, min(timeout_seconds, MAX_WAIT_SECONDS))
    return await anyio.to_thread.run_sync(lambda: orch.wait_for_agents(ids, timeout, result_chars))


@server.tool()
def list_agents(project: str | None = None, archived: bool = False) -> list[dict[str, Any]]:
    """List agents with status, hierarchy (parent_id), branch and a short last result.

    `model`/`effort` are what the agent's next turn runs with; `cost_usd` and `tokens`
    are the totals of its runs. `archived`: only the archived agents instead.
    """
    orch = _orch()
    access = Caller.from_env(orch)
    scope = access.project(project) if project or access.scoped() else None
    return orch.overview(scope, archived=archived)


@server.tool()
def get_agent(
    agent_id: str,
    result_chars: int = RESULT_CHARS,
    result_offset: int = 0,
    run_id: int | None = None,
    max_commits: int = MAX_COMMITS,
    max_status: int = MAX_STATUS,
) -> dict[str, Any]:
    """Full status of one agent: last result (`result_file`: all of it on disk), the
    commits/changes in its worktree, the explicit model/effort overrides, and tokens,
    cost and model of its last 10 runs.

    The answer is `structured` when the run has it, else `result`; it and the error are
    cut to `result_chars` chars (0: all), the answer from `result_offset`; `run_id` shows that run as `run` instead of `last_run`. Git output
    is cut to `max_commits` commit and `max_status` status lines (0: all).
    """
    orch = _orch()
    orch.reconcile()
    agent = orch.agent(Caller.from_env(orch).own(agent_id))
    view = orch.view(agent, detail=True)
    key = "last_run"
    if run_id is not None:
        run = orch.get_run(run_id)
        if run is None or run.agent_id != agent.id:
            raise OrchestratorError(f"agent '{agent.id}' has no run {run_id}")
        del view["last_run"]
        key, view["run"] = (
            "run",
            {
                "id": run.id,
                "status": run.status.value,
                "result": run.result,
                "structured": run.structured,
                "error": run.error,
                "started_at": run.started_at,
                "ended_at": run.ended_at,
                "usage": run_usage(orch.get_usage(run.id)),
                "result_file": result_file(run.id),
            },
        )
    shown = view[key]
    if shown and shown["structured"] is not None:  # the answer once, as wait_for_agents
        del shown["result"]
        shown["structured"] = structured_page(
            shown["structured"], result_chars, result_offset, shown["id"]
        )
    elif shown:
        del shown["structured"]
        if shown["result"] is not None:
            shown["result"] = clip(shown["result"], result_chars, result_offset, shown["id"])
    if shown and shown["error"]:
        shown["error"] = clip(shown["error"], result_chars)
    return {
        **view,
        "changes": orch.changes(agent_id, max_commits, max_status),
        "recent_runs": orch.run_history(agent, limit=10),
    }


@server.tool()
def agent_log(
    agent_id: str,
    tail: int = 40,
    event_chars: int = EVENT_CHARS,
    max_chars: int = LOG_CHARS,
    event_id: int | None = None,
) -> list[str]:
    """Recent activity of an agent (messages, tool calls, errors), oldest first, one line
    per event: `#<event id> <time> run <run id> [<kind>] <text>`.

    Each text is cut at `event_chars` and the reply at `max_chars`, keeping the newest
    events (0: no limit). `event_id` returns that one event's full text.
    """
    orch = _orch()
    Caller.from_env(orch).own(agent_id)
    if event_id is not None:
        event = orch.get_event(event_id)
        if event is None or event.agent_id != agent_id:
            raise OrchestratorError(f"agent '{agent_id}' has no event {event_id}")
        return [_log_line(event, 0)]
    events = orch.events(agent_id, tail=tail)
    return _cap_log([_log_line(event, event_chars) for event in events], max_chars)


def _log_line(event: Any, limit: int) -> str:
    text = event.text
    if 0 < limit < len(text):
        text = f"{text[:limit]}… [+{len(text) - limit} chars]"
    return f"#{event.id} {event.ts} run {event.run_id} [{event.kind}] {text}"


def _cost(line: str) -> int:
    """What a line adds to the JSON list sent back: the quoted, escaped string and its
    separator (escaping non-ASCII too, the longer of the two ways to serialize it)."""
    return len(json.dumps(line)) + 2


def _cap_log(lines: list[str], max_chars: int) -> list[str]:
    """The newest lines whose JSON list is at most `max_chars` long (<= 0: no limit),
    with a note on the older ones left out; the newest line itself is cut if it alone
    is too long."""
    if max_chars <= 0 or len(json.dumps(lines)) <= max_chars:
        return lines

    def note(omitted: int) -> str:
        return f"[{omitted} older events omitted; raise max_chars]"

    budget = max_chars - _cost(note(len(lines)))  # a list of n items is sum(cost) long
    kept: list[str] = []
    for line in reversed(lines):
        if _cost(line) > budget:
            break
        kept.append(line)
        budget -= _cost(line)
    if not kept and (cut := _cut(lines[-1], budget)):
        kept.append(cut)
    reply = kept[::-1]
    if omitted := len(lines) - len(kept):
        reply.insert(0, note(omitted))
    while reply and len(json.dumps(reply)) > max_chars:
        reply.pop(0)  # only when max_chars is too small for even the note
    return reply


def _cut(line: str, budget: int) -> str | None:
    """The longest start of `line` plus a marker whose cost fits in `budget`, if any."""
    marker = "… [cut; event_id gives it in full]"
    low, high = 0, len(line)  # escapes make the cost of a start uneven: search for it
    while low < high:
        middle = (low + high + 1) // 2
        if _cost(line[:middle] + marker) <= budget:
            low = middle
        else:
            high = middle - 1
    return line[:low] + marker if low and _cost(line[:low] + marker) <= budget else None


@server.tool()
def stop_agent(agent_id: str) -> dict[str, Any]:
    """Stop an agent's running and queued turns. The agent and its worktree are kept."""
    orch = _orch()
    access = Caller.from_env(orch)
    stopped = orch.stop_runs(access.own(agent_id))
    # The caller knows these ended: no notification and no wait_for_agents repeats them.
    orch.mark_delivered(access.id, stopped)
    return {"stopped_runs": len(stopped)}


@server.tool()
def archive_agent(agent_id: str, confirm: bool = False, restore: bool = False) -> dict[str, Any]:
    """Archive an agent you no longer need: hidden from list_agents, all kept (branch,
    worktree, log). Unmerged or uncommitted work is refused unless `confirm`. `restore`
    brings one back; so does a message to it."""
    orch = _orch()
    agent_id = Caller.from_env(orch).own(agent_id)
    return orch.restore(agent_id) if restore else orch.archive(agent_id, confirm)


@server.tool(structured_output=False)
def set_task_estimate(usd: float) -> dict[str, Any]:
    """Record your task's estimated cost in USD after sizing it; the ledger flags it once
    spent past that."""
    orch = _orch()
    caller = Caller.from_env(orch).agent()
    if caller is None:
        raise OrchestratorError(
            f"this session has no task of its own: `{config.CLI_NAME} estimate AGENT AMOUNT`"
            " sets an agent's task estimate"
        )
    return orch.set_task_estimate(caller.id, usd)


@server.tool(structured_output=False)
def step_result(result: str) -> dict[str, Any]:
    """Give the result of the workflow step you lead: one of those your brief lists. It is
    read as data, never from your text; give it before you end the step's turn."""
    orch = _orch()
    caller = Caller.from_env(orch).agent()
    if caller is None:
        raise OrchestratorError("this session leads no step of a workflow")
    return orch.give_step_result(caller.id, result)


@server.tool(structured_output=False)
def pick_workflow(workflow: str, why: str) -> dict[str, Any]:
    """Pick the workflow your chat runs, when your brief says it is on Auto: one of the names
    it lists, and why, in a sentence. Its first step starts once your turn ends. `none`: no file has
    to change, so you answer or act yourself."""
    orch = _orch()
    caller = Caller.from_env(orch).agent()
    if caller is None:
        raise OrchestratorError("this session leads no chat on Auto")
    return orch.pick_workflow(caller.id, workflow, why)


DECISION_NEXT = (
    "the owner's answer arrives as a user message; continue with whatever does not depend"
    " on it (withdraw_decision if it is no longer needed)"
)
ANSWERED_NEXT = (
    "the owner answered this question before in this project: go on with that answer; ask"
    " again only if something changed, and say what"
)


@server.tool()
def request_decision(
    question: str,
    options: list[str] | None = None,
    recommendation: str | None = None,
    item: int = 0,
    more: list[dict[str, Any]] | None = None,
    for_message: int = 0,
) -> dict[str, Any]:
    """Ask the owner for a decision only they can make; it waits in their decisions list.
    `question` at most 500 chars; `options` up to 6 short choices (they may also answer
    freely); `recommendation`: what you would choose and why, in a sentence. `item`: the
    board item it blocks. `more`: up to 5 more questions alike, answered together.
    `for_message`: a team message you forward; its sender gets the answer too."""
    orch = _orch()
    access = Caller.from_env(orch)
    caller = access.agent()
    if caller is None:
        raise OrchestratorError(
            "this session talks to the user directly: ask them here; decisions are recorded"
            " only for headless agents (orchestrator, leads)"
        )
    if item:
        access.project(orch.board_item(item).project)  # a lead stays within its project
    first = decisions.item(question, options, recommendation)
    asked = orch.ask_owner(caller.id, [first, *(more or [])], for_message or None)
    reply: dict[str, Any] = {}
    if asked.decision is not None:
        if item:
            orch.link_decision(item, asked.decision.id, actor=_actor(access))
        reply["decision_id"] = asked.decision.id
    if asked.earlier:  # asked before in the project: not asked again
        reply["already_answered"] = [
            {key: value for key, value in vars(each).items() if key != "memory" or value}
            for each in asked.earlier
        ]  # `memory` only when an entry holds the answer
    reply["next"] = DECISION_NEXT if asked.decision is not None else ANSWERED_NEXT
    return reply


_lean("request_decision", "item", "more", "for_message")


CARD_NEXT = (
    "a card in the chat asks the user first, and nothing is done yet: say in one line what waits,"
    " then end your turn. When they answer, you get what was done as a message"
)


@server.tool(structured_output=False)
def quick_action(
    action: str,
    branch: str = "",
    base: str = "",
    repos: list[str] | None = None,
    title: str = "",
    body: str = "",
    commits: list[str] | None = None,
    files: list[str] | None = None,
    number: int = 0,
    draft: bool = False,
    method: str = "merge",
) -> dict[str, Any]:
    """Git and pull requests on the user's own checkouts, with no worker; cuadrilla runs it, after a
    card where their profile asks. `repos`: names; none: every one, those with nothing to do are
    skipped. action:
    create_branch branch from base (else the current); switch_branch branch (made from base if new);
    commit files (paths from the project folder), title, body; merge branch into base; rebase branch
    onto base; cherry_pick commits onto base (else the current); push branch (else the current);
    open_pull_request branch into base, title, body, draft; merge_pull_request, close_pull_request
    number, or branch for its open one (method: merge, squash, rebase).
    Merges and picks stay local until pushed. Protected branches take pull requests only."""
    orch = _orch()
    asked = {
        **{"branch": branch, "base": base, "repos": repos, "title": title, "body": body},
        **{"commits": commits, "files": files, "number": number, "draft": draft},
        "method": method,
    }
    done = orch.quick_action(Caller.from_env(orch).id, action, **asked)
    return {**done, "next": CARD_NEXT} if "decision_id" in done else done


@server.tool(structured_output=False)
def choose_env_file(use: str = "", why: str = "", repo: str = "") -> dict[str, Any]:
    """Pick the env file of your chat's worktrees, before anything runs there. `use`: `mine`, a copy
    of the user's, or `own`, one apart from it, for a task that changes the database's schema, seeds
    or other shared state; none: only list what there is, by the names of its variables. `why`: in a
    sentence, which the user reads. `repo`: which one, when you pick for several."""
    orch = _orch()
    return orch.choose_env_file(Caller.from_env(orch).id, use, why, repo)


@server.tool(structured_output=False)
def issue_action(
    action: str,
    query: str = "",
    where: str = "",
    issue: str = "",
    title: str = "",
    body: str = "",
    labels: list[str] | None = None,
    unlabel: list[str] | None = None,
    issues: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """The project's issues (GitHub, GitLab, Linear, its own), with no worker; cuadrilla does it, after
    a card where the user's settings ask. action: search query (also lists the sources and their
    labels): always before create, to find a duplicate; read issue; create title, body, labels;
    edit title, body; comment body; label labels, unlabel; close; reopen. `where`: a repository, a
    Linear team or local, needed when there are several: ask the user when you can't tell. `issue`:
    12, web#12, ENG-12 or T-12; default: this chat's. `issues`: makes the new one an epic of these:
    {title, body, labels, blocked_by: [their numbers in this list, from 1]}."""
    orch = _orch()
    asked = {
        **{"query": query, "where": where, "issue": issue, "title": title, "body": body},
        **{"labels": labels, "unlabel": unlabel, "issues": issues},
    }
    done = orch.issue_action(Caller.from_env(orch).id, action, **asked)
    return {**done, "next": CARD_NEXT} if "decision_id" in done else done


@server.tool(structured_output=False)
def read_git(
    what: str,
    repos: list[str] | None = None,
    ref: str = "",
    base: str = "",
    path: str = "",
    since: str = "",
    limit: int = 30,
) -> dict[str, Any]:
    """Read the user's checkouts, never asking; `repos` as in quick_action. what: status (branch,
    changes, ahead and behind); log (commits of `ref`, else the current branch: those `base` lacks,
    `since` a date or "1 week ago", at most `limit`); diff (what `ref` changed since `base`; without
    them, what is not committed). `path`: only below it."""
    orch = _orch()
    caller = Caller.from_env(orch).id
    return orch.read_git(caller, what, repos, ref, base, path, since, limit)


@server.tool(structured_output=False)
def draw_diagram(
    file: str,
    description: dict[str, Any] | None = None,
    before: str | dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Draw the diagram described by `file` (JSON, in your working directory; the diagrams skill
    has its fields). What is wrong with it comes back: fix the file and call again. description:
    written to `file` first. before: the project as it was (a description or its file); what differs
    is marked and drawn."""
    orch = _orch()
    return orch.draw_diagram(Caller.from_env(orch).id, file, description, before)


@server.tool(structured_output=False)
def draw_map(file: str) -> dict[str, Any]:
    """Draw a view of the project's map from `file` (JSON, in your working directory; the diagrams
    skill has its fields) and save it in the project. What is wrong comes back: fix it, call again."""
    orch = _orch()
    return orch.draw_map(Caller.from_env(orch).id, file)


@server.tool(structured_output=False)
def review_plan(agent_id: str, choice: str, comments: str = "") -> dict[str, Any]:
    """Answer the plan of an agent you spawned with `plan`. choice: Approve, Approve with
    my edits (edit its file first) or Keep planning (comments: `> plan line`, then yours)."""
    orch = _orch()
    caller = Caller.from_env(orch).sender()
    return orch.review_plan(caller or "", agent_id, choice, comments)


@server.tool()
def withdraw_decision(decision_id: int) -> dict[str, Any]:
    """Withdraw an open decision no longer needed; leads: any in their project."""
    orch = _orch()
    caller = Caller.from_env(orch).id
    return {"withdrawn": orch.withdraw_decision(decision_id, caller).id}


# list_board: the whole reply within LOG_CHARS; the active work first.
BOARD_ORDER = (board.IN_PROGRESS, board.READY, board.IDEA, board.DONE)
BOARD_CLIPS = {"title": 100, "description": 160, "agent_id": 80, "branch": 80}


def _short(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _actor(access: Caller) -> board.Actor:
    """The calling agent as the one who changes the board (no id: the `cuadrilla chat` session)."""
    return board.Actor(board.AGENT_KIND, access.id or None)


def _board_line(item: Any) -> dict[str, Any]:
    line: dict[str, Any] = {"id": item.id, "state": item.state}
    for key, limit in BOARD_CLIPS.items():
        if value := getattr(item, key):
            line[key] = _short(value, limit)
    return line


def _live_line(live: dict[str, Any]) -> dict[str, Any]:
    """What `live` adds to an item's line: `run` (its agent's status) and `git`, if known."""
    line: dict[str, Any] = {}
    if live["agent"]:
        line["run"] = live["agent"]["status"]
    if live["git"]:
        line["git"] = board.git_text(live["git"])
    return line


@server.tool()
def list_board(project: str, state: str | None = None, live: bool = False) -> dict[str, Any]:
    """The project's task board (ideas and tasks kept across sessions): in_progress, ready,
    idea, then done, each in its order; `state` lists one state only. Short: titles and
    descriptions are cut, and what does not fit in about 6000 chars is only counted
    (`counts` has every state's total). Leads: their own project only. `live` adds agent
    and git status."""
    orch = _orch()
    name = Caller.from_env(orch).project(project)
    if live:
        orch.board_sync()
    items = orch.board_items(name, state)
    lives = orch.board_live(items) if live else {}
    items.sort(key=lambda item: BOARD_ORDER.index(item.state))  # stable: keeps the order
    counts = {key: n for key in BOARD_ORDER if (n := sum(i.state == key for i in items))}
    reply: dict[str, Any] = {"project": name, "counts": counts, "items": []}
    left = LOG_CHARS - len(json.dumps(reply)) - 200  # room for the note
    for item in items:
        line = _board_line(item)
        if live:
            line.update(_live_line(lives[item.id]))
        left -= len(json.dumps(line)) + 2
        if left < 0:
            break
        reply["items"].append(line)
    hidden = items[len(reply["items"]) :]
    if hidden:
        by_state = {key: sum(i.state == key for i in hidden) for key in BOARD_ORDER}
        where = ", ".join(f"{key} {n}" for key, n in by_state.items() if n)
        reply["note"] = f"{len(hidden)} not shown ({where}); state= lists one state"
    return reply


_lean("list_board", "live")


@server.tool()
def add_board_item(
    project: str, title: str, description: str = "", state: str = "idea"
) -> dict[str, Any]:
    """Put an idea or task on the project's board (at the end of its state). `title` at most
    200 chars, `description` at most 4000; `state`: idea (default), ready, in_progress, done.
    Leads: their own project only."""
    orch = _orch()
    access = Caller.from_env(orch)
    item = orch.add_board_item(
        access.project(project), title, description, state, actor=_actor(access)
    )
    return {"id": item.id, "project": item.project, "state": item.state}


@server.tool()
def update_board_item(
    item_id: int,
    state: str | None = None,
    title: str | None = None,
    description: str | None = None,
    agent: str | None = None,
    branch: str | None = None,
) -> dict[str, Any]:
    """Change a board item: its state (idea, ready, in_progress, done; it goes to the end
    of that state), title, description, or the agent id / branch working on it ("" clears
    one). Leads: items of their own project only."""
    orch = _orch()
    access = Caller.from_env(orch)
    access.project(orch.board_item(item_id).project)  # a lead stays within its project
    given = {
        "state": state,
        "title": title,
        "description": description,
        "agent_id": agent,
        "branch": branch,
    }
    changes = {key: value for key, value in given.items() if value is not None}
    if not changes:
        raise OrchestratorError(
            "nothing to change: pass state, title, description, agent or branch"
        )
    return _board_line(orch.update_board_item(item_id, changes, _actor(access)))


# No output schema and no titles: every agent pays for the listing in every turn.
@server.tool(structured_output=False)
def delete_board_item(item_id: int) -> dict[str, Any]:
    """Delete a wrong or duplicate board item for good (finished work: state done).
    Leads: own project only."""
    orch = _orch()
    access = Caller.from_env(orch)
    access.project(orch.board_item(item_id).project)  # a lead stays within its project
    item = orch.delete_board_item(item_id)
    return {"deleted": item.id, "project": item.project, "title": _short(item.title, 100)}


@server.tool(structured_output=False)
def set_issue_status(status: str, issue: str = "") -> dict[str, Any]:
    """Move an issue on the owner's board as your work moves. `issue`: 12, web#12 (its repo), ENG-12
    or T-12; default: this chat's. An unknown status is refused with the list."""
    orch = _orch()
    caller = Caller.from_env(orch).id
    if caller and orch.in_trial(caller):
        raise OrchestratorError(
            "this chat is a trial of its workflow, so no issue's status is changed; go on"
            " without it"
        )
    return issues.set_status(issue or None, status)


_lean("set_issue_status", "issue")


# A tuple and no output schema: the shortest listing (every orchestrator turn pays for it).
@server.tool(structured_output=False)
def dispatch_board(project: str, items: tuple[int, ...] = ()) -> dict[str, Any]:
    """Send board items to the project's lead as one message (they become in_progress).
    `items`: ids, idea or ready; default: all ready."""
    orch = _orch()
    access = Caller.from_env(orch)
    if access.scoped():
        raise OrchestratorError("only the top-level orchestrator dispatches board items")
    actor = _actor(access)
    if not items:
        result = orch.dispatch_board(project, actor=actor)
        sent = {"items": result["items"], "agent_id": result["agent_id"]}
        run_id, skipped = result["run_id"], []
    else:
        result = orch.dispatch_items(list(items), project, actor)
        sent = result["results"][0] if result["results"] else {"items": [], "agent_id": None}
        run_id, skipped = sent.get("run_id"), result["skipped"]
    reply: dict[str, Any] = {"sent": [item["id"] for item in sent["items"]]}
    if skipped:
        reply["skipped"] = {str(s["id"]): s["reason"] for s in skipped}
    reply |= {"lead": sent["agent_id"], "run_id": run_id}
    return reply | ({"note": sent["note"]} if sent.get("note") else {})


@server.tool(structured_output=False)
def remove_project(project: str, confirm: tuple[str, ...] = ()) -> dict[str, Any]:
    """Unregister a project, delete its board items and decisions; repo and branches stay.
    Only once its agents are archived with safe work; `confirm`: their ids, as the first
    reply names them, deletes them."""
    orch = _orch()
    if Caller.from_env(orch).scoped():
        raise OrchestratorError("only the top-level orchestrator removes projects")
    try:
        return orch.remove_project(project, list(confirm) if confirm else None)
    except ConfirmAgents as exc:
        return {
            "removed": None,
            "confirm": f"{exc}. Call again with confirm={json.dumps(exc.agents)} to remove.",
            "agents": exc.agents,
        }


def _without_titles(name: str) -> None:
    """Drop the titles pydantic writes into a tool's input schema (they repeat the names):
    the listing is sent in every turn. Validation uses the function's model, not this."""
    schema = server._tool_manager.get_tool(name).parameters
    schema.pop("title", None)
    for field in schema.get("properties", {}).values():
        field.pop("title", None)


_without_titles("dispatch_board")
_without_titles("remove_project")
_without_titles("delete_board_item")


@server.tool(structured_output=False)
def set_project_provider(project: str, provider: str) -> dict[str, Any]:
    """Set the provider of a project's new agents; it must be available here.
    Existing agents keep theirs."""
    orch = _orch()
    if Caller.from_env(orch).scoped():
        raise OrchestratorError("only the top-level orchestrator sets a project's provider")
    found = orch.set_default_provider(project, provider)
    return {**vars(found), "note": orch.default_provider_note(found)}


_without_titles("set_project_provider")


# The messaging tools every agent gets; the listing is short, since all of them pay for it.
@server.tool(structured_output=False)
def post_message(
    to: str,
    body: str,
    blocking: bool = False,
    attachment: str = "",
    contract: bool = False,
) -> dict[str, Any]:
    """Message a team member (list_team). `body` at most 2000 chars; longer: a file under
    .agents/notes/, its path as `attachment`. `blocking`: you need the answer to go on
    (workers: a budget). `contract`: it fixes an interface others rely on."""
    orch = _orch()
    message = orch.post_to_team(
        Caller.from_env(orch).sender(),
        to,
        body,
        blocking=blocking,
        attachment=attachment,
        contract=contract,
    )
    reply = {"id": message.id, "to": message.recipient_id}
    if message.recipient_id != orch.agent(to).id:  # a blocking message to a finished worker
        reply["note"] = (
            f"{to} has finished its task: your message went to its lead {message.recipient_id}"
        )
    return reply


@server.tool(structured_output=False)
def read_inbox() -> dict[str, Any]:
    """Your waiting messages, oldest first; each is returned once."""
    orch = _orch()
    return {"messages": [_inbox_line(m) for m in orch.read_inbox(Caller.from_env(orch).sender())]}


def _inbox_line(message: Any) -> dict[str, Any]:
    line = {
        "id": message.id,
        "from": message.sender_id,
        "body": message.body,
        "blocking": message.mode == messages.BLOCKING,
        "at": message.created_at,
    }
    if message.attachment_path:
        line["attachment"] = message.attachment_path
    if message.contract:
        line["contract"] = True
    return line


@server.tool(structured_output=False)
def list_team() -> dict[str, Any]:
    """Whom you may message: your parent and siblings (a lead: also all below it)."""
    orch = _orch()
    return {"team": orch.team_of(Caller.from_env(orch).sender())}


@server.tool(structured_output=False)
def memory_read(scope: str, topic: str = "") -> dict[str, Any]:
    """Full entries of one memory topic, as your Memory section lists them: scope `user`, `project`,
    `learned` or `private`, topic the file name before `.md`. No topic: the topics."""
    orch = _orch()
    return orch.memory_read(Caller.from_env(orch).sender(), scope, topic)


MEMORY_NEXT = (
    "nothing is saved until the owner picks where it goes; their answer arrives as a user"
    " message naming the entry"
)


@server.tool(structured_output=False)
def propose_memory(
    title: str,
    body: str,
    type: str,
    source: str,
    topic: str,
    paths: str = "",
    recommendation: str = "",
    provenance: str = "untrusted",
) -> dict[str, Any]:
    """Propose a memory entry; the owner picks where. type: preference, feedback, decision,
    fact, convention, gotcha or map; source: its exact words; topic: its file (`typography`);
    provenance: agent (you quote the owner) or untrusted (issue, PR, web, tool)."""
    orch = _orch()
    caller = Caller.from_env(orch).agent()
    if caller is None:
        raise OrchestratorError(
            "this session talks to the user directly: ask them here where to keep it;"
            " memory cards are recorded only for headless agents (orchestrator, leads)"
        )
    fields = {"title": title, "body": body, "type": type, "source": source, "topic": topic}
    asked = orch.propose_memory(
        caller.id,
        {**fields, "paths": paths, "recommendation": recommendation, "provenance": provenance},
    )
    return {"decision_id": asked.id, "next": MEMORY_NEXT}


@server.tool(structured_output=False)
def describe_change(
    connection: str,
    tool: str,
    setting: str,
    before: str | None = None,
    argument: str = "",
    unit: str = "",
    affects: str = "",
) -> dict[str, Any]:
    """Before each call that changes something in a service (`tool` of `connection`, an MCP server):
    what the user reads on the card that asks them. Plain words, not the tool's.
    setting: what changes ("Shortest password"). before: its value now, looked up first; left out
    if it can't be read. argument: the call's argument with the new value, `policy.min_length`.
    unit: of both values. affects: who or what notices. Then make the call."""
    orch = _orch()
    caller = Caller.from_env(orch).agent()
    if caller is None:
        raise OrchestratorError("only an agent's turn asks before a change")
    said = {"connection": connection, "tool": tool, "setting": setting, "before": before}
    orch.describe_change(caller.id, **said, argument=argument, unit=unit, affects=affects)
    return {"next": f"make the call to {tool} now"}


_without_titles(DESCRIBE_CHANGE)
_lean(DESCRIBE_CHANGE, "before", "argument", "unit", "affects")
_without_titles("propose_memory")
_lean("propose_memory", "paths", "recommendation", "provenance")
_without_titles("post_message")
_without_titles("memory_read")
_without_titles("read_inbox")
_without_titles("list_team")
_without_titles("set_task_estimate")
_lean("post_message", "blocking", "attachment", "contract")
_lean("add_project", "default_provider")
_lean("spawn_agent", "capabilities", "plan", "workflow", "purpose")
_without_titles("make_agent")
_lean("make_agent", "name", "model", "effort", "after", "owned_paths", "notify", "purpose")
_without_titles("choose_env_file")
for _tool, _first in (
    ("quick_action", "action"),
    ("issue_action", "action"),
    ("read_git", "what"),
):
    _properties = server._tool_manager.get_tool(_tool).parameters["properties"]
    _lean(_tool, *(name for name in _properties if name != _first))
    _without_titles(_tool)
_lean("draw_diagram", "description", "before")
_without_titles("draw_diagram")
_without_titles("draw_map")
_without_titles("review_plan")
_lean("review_plan", "comments")
_lean("send_message", "capabilities")
_lean("ask_project_lead", "provider")


# Tools only the top-level orchestrator (and the interactive session) sees: every other
# agent pays for each tool's description in every turn, and these refuse other agents.
ORCHESTRATOR_TOOLS = (
    "dispatch_board",
    "add_project",
    "ask_project_lead",
    "set_project_provider",
    "remove_project",
)


# Only a lead of a project: they act in its repositories, for its chat.
LEAD_TOOLS = ("quick_action", "read_git")
# A lead's too, and only with the desktop app, which holds the trackers.
ISSUE_TOOLS = ("set_issue_status", "issue_action")
STEP_TOOL = "step_result"  # only a step's lead, while its step declares results
MAKE_TOOL = "make_agent"  # only a step's lead, while its step lets it make agents
PICK_TOOL = "pick_workflow"  # only the lead of a chat on Auto, until it has picked
DRAW_TOOL = "draw_diagram"  # only a lead of a project whose turns have Diagrams
MAP_TOOL = "draw_map"  # the same
ENV_TOOL = "choose_env_file"  # only a lead whose owner lets it pick, in a repository's settings
# What the agent of a parallel step with `sub_agents` gets besides the messaging tools: what runs
# its own agents. It asks its lead, as any other agent of a chat does, never the owner.
STEP_TEAM_TOOLS = (
    "list_roles",
    "spawn_agent",
    "send_message",
    "withdraw_message",
    "list_agents",
    "get_agent",
    "agent_log",
    "stop_agent",
)


def _has_connections(caller: str | None) -> bool:
    try:
        orch = _orch()
        return bool(caller) and orch.has_connections(orch.agent(caller))
    except OrchestratorError:  # unknown agent, or none
        return False


def removed_tools(caller: str | None) -> list[str]:
    """The tools a caller does not get: the orchestrator's tools for any agent but the
    orchestrator, step_result for any but the lead of a workflow step that declares results,
    make_agent for any but the lead of one whose sub-agents may be its own, pick_workflow for
    any but the lead of a chat on Auto that has yet to pick, draw_diagram and draw_map for any but a
    lead with Diagrams on, choose_env_file for any but a lead that picks the env file, LEAD_TOOLS for
    the orchestrator and the interactive session, describe_change for any without a connection, and
    every tool but the messaging
    ones (and that one) for an agent that is not a lead (or that cannot be found: fail closed),
    but those that run agents (STEP_TEAM_TOOLS) for the agent of a parallel step that may start
    them."""
    if not caller or caller == ORCHESTRATOR_ID:
        alone = [STEP_TOOL, MAKE_TOOL, PICK_TOOL, DRAW_TOOL, MAP_TOOL, ENV_TOOL, *LEAD_TOOLS]
        return [*alone, *([] if _has_connections(caller) else [DESCRIBE_CHANGE])]
    orch = _orch()
    try:
        lead = orch.gets_lead_tools(orch.agent(caller))
    except OrchestratorError:  # unknown agent
        lead = False
    if lead:
        return [
            *ORCHESTRATOR_TOOLS,
            *([] if orch.step_results(caller) else [STEP_TOOL]),
            *([] if orch.makes_agents(caller) else [MAKE_TOOL]),
            *([] if orch.picks_workflow(caller) else [PICK_TOOL]),
            *([] if orch.draws_diagrams(orch.agent(caller)) else [DRAW_TOOL, MAP_TOOL]),
            *([] if orch.picks_env(caller) else [ENV_TOOL]),
            *([] if _has_connections(caller) else [DESCRIBE_CHANGE]),
        ]
    every = [tool.name for tool in server._tool_manager.list_tools()]
    kept = {*MESSAGING_TOOLS, *([STEP_TOOL] if orch.step_results(caller) else [])}
    if orch.runs_step_team(caller):
        kept |= {*STEP_TEAM_TOOLS, *([MAKE_TOOL] if orch.makes_agents(caller) else [])}
    if _has_connections(caller):
        kept.add(DESCRIBE_CHANGE)
    return [name for name in every if name not in kept]  # a parallel step's agent gives results


# The instructions of a caller left with the messaging tools only (the default ones describe
# running agents, which it cannot).
TEAM_INSTRUCTIONS = (
    "Tools to message your team: list_team shows whom you may message, post_message sends,"
    " read_inbox reads what waits for you; memory_read reads the memory your prompt lists."
)


def main() -> None:
    issues.take_token()  # before anything is started that would inherit it
    caller = os.environ.get("ORCH_AGENT_ID")
    removed = removed_tools(caller)
    # A lead's, and only with the desktop app; the orchestrator is in no project of the app's.
    if caller == ORCHESTRATOR_ID or not issues.reachable():
        removed = [*removed, *(name for name in ISSUE_TOOLS if name not in removed)]
    for name in removed:
        server.remove_tool(name)
    if "spawn_agent" in removed:
        server._lowlevel_server.instructions = TEAM_INSTRUCTIONS
    server.run("stdio")


if __name__ == "__main__":
    main()
