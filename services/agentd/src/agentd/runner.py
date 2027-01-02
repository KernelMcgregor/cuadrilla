"""Executes one run in its own detached process: `python -m agentd.runner <run_id>`.

The runner waits for the run's turn (dependencies, then the agent's turn order, see
`Store.may_start`), prepares the workspace, launches the provider CLI and translates its
output stream into events. Because every run has its own process there is no daemon to
keep alive: whoever queued the run (CLI, MCP server) may exit immediately. When the run
has ended, in whatever way, the runner goes through the end-of-run steps
(core/lifecycle.run_ended), e.g. whether a parent is due a notification.
"""

from __future__ import annotations

import contextlib
import dataclasses
import json
import os
import queue
import re
import signal
import subprocess
import sys
import threading
import time
import uuid
from collections.abc import Iterable, Iterator, Mapping, Sequence
from pathlib import Path
from typing import Any

from . import (
    approvals,
    branch_flow,
    capabilities,
    chat_ports,
    checklists,
    config,
    connections,
    copies,
    decisions,
    edits,
    git,
    issues,
    keep_awake,
    loadout,
    mcp,
    mcp_keys,
    memory_prompt,
    messages,
    notify,
    owner,
    plans,
    preview,
    providers,
    record,
    redact,
    repo_trees,
    roles,
    run_commands,
    settings,
    skill_routing,
    task_workflow,
    workflow_picks,
    workflows,
)
from . import skills as skill_registry
from . import worktree_setup as setup_commands
from .core import (
    auto_pick,
    bus,
    connection_access,
    costs,
    done_means,
    env_files,
    folders,
    git_steps,
    lifecycle,
    memories,
    project_map,
    read_only,
    steps,
    worktree_setup,
    worktrees,
)
from .core import connections as connection_ops
from .models import (
    CHECKLIST,
    COMPACT,
    CONTEXT_FIELDS,
    HOOK_CALL,
    HOOKS_TAKEN,
    MCP_TOOLS,
    MESSAGE,
    NOTIFICATION,
    SIGN_IN,
    TOOL_DONE,
    Agent,
    Event,
    HookCall,
    Project,
    Run,
    RunStatus,
    ToolCall,
    Usage,
)
from .providers import McpServer, RunContext, locate
from .providers.base import (
    ASK,
    NOTIFICATION_RESULT,
    STDERR_FILE,
    Ask,
    Invocation,
    Planning,
    Wiring,
    server_references,
    turn_stream,
    wired_servers,
)
from .providers.stream_hooks import PROOF
from .store import Store, now
from .textfmt import kilo, one_line
from .timeline import AgentRuns

POLL_SECONDS = 0.5
RECONCILE_EVERY = 10  # polls
RESULT_REF = re.compile(r"\{\{result:([\w.-]+)(:full)?\}\}")
RESULT_CHARS = 4000  # text of a {{result:<agent-id>}} reference without :full


class Stopped(Exception):
    pass


def _raise_stopped(signum: int, frame: object) -> None:
    raise Stopped


def wait_for_turn(store: Store, run: Run) -> str | None:
    """Block until the message run has taken its agent's turn (it is then marked running).
    Returns a reason when it must be skipped instead; raises notify.Gone when the run was
    removed or ended by someone else meanwhile."""
    polls = 0
    while True:
        # Withdrawn meanwhile (Orchestrator.withdraw deletes it): end at this safe point.
        if store.get_run(run.id) is None:
            raise notify.Gone
        blocked = False
        for dep_id in run.depends_on:
            dep = store.get_run(dep_id)
            if dep is None:
                return f"dependency run {dep_id} no longer exists"
            if dep.status.active:
                blocked = True
            elif dep.status is not RunStatus.DONE:
                return f"dependency run {dep_id} ({dep.agent_id}) ended as {dep.status.value}"
        if not blocked:
            started = store.take_turn(run, MESSAGE)
            if started is None:
                raise notify.Gone
            if started:
                return None
        polls += 1
        if polls % RECONCILE_EVERY == 0:
            store.reconcile()
        time.sleep(POLL_SECONDS)


def prepare_workspace(
    agent: Agent, project: Project | None, trees: list[repo_trees.Tree] | None = None
) -> list[str]:
    """Create the agent's worktree on first use; return extra dirs it must be able to write.
    `trees`: the repositories of its workspace, in a folder that holds several."""
    cwd = Path(agent.cwd)
    if project is not None and not project.git:
        if not cwd.exists():
            raise RuntimeError(f"workspace {cwd} does not exist (is its owner agent done yet?)")
        return repo_trees.git_dirs(trees or [])
    if not cwd.exists():
        if not agent.owns_worktree or project is None:
            raise RuntimeError(f"workspace {cwd} does not exist (is its owner agent done yet?)")
        git.add_worktree(project.path, cwd, agent.branch, agent.base_ref or project.base_branch)
    try:
        shared_git = git.common_dir(cwd)
    except git.GitError:
        return []
    keep_out_of_git(cwd)
    # In a worktree commits land in the main repository's .git, outside the cwd.
    return [] if shared_git.is_relative_to(cwd) else [str(shared_git)]


def keep_out_of_git(cwd: Path, folders: Sequence[str] = worktrees.WORKING_DIRS) -> None:
    """Give each of `folders` (the agent's own, by default worktrees.WORKING_DIRS) a `.gitignore`
    of `*`, so `git add -A` leaves its files, such as the agent's identity file and notes, out of
    its commits; the tracked `.gitignore` and `info/exclude` (which the user's own checkout
    shares) stay as they are. One already there is kept, and nothing is written through a link,
    which could point outside the working directory."""
    for folder in folders:
        path = cwd / folder / ".gitignore"
        steps = [cwd / ".agents", cwd / folder, path]
        if path.exists() or any(step.is_symlink() for step in steps):
            continue
        with contextlib.suppress(OSError):  # e.g. the agent made a file of the folder
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("*\n", encoding="utf-8")


def task_roles(store: Store, agent: Agent, project: Project | None) -> bool:
    """On a task lead's turn, write the roles of the task's workflow that its task folder
    does not have yet (task_workflow.py), and in a chat's step the step's role as its lead's
    (steps.write_role); whether any was written, none before a chat on Auto has picked its
    workflow (core/auto_pick.py). Raises TurnRefused for a workflow that does not load."""
    if project is None or task_workflow.lead_of(store, agent) != agent:
        return False
    if workflow_picks.picking(store, agent.id):
        return False
    folder = task_workflow.roles_dir(store, agent)
    try:
        seated = steps.write_role(store, agent)
        workflow = task_workflow.of_lead(store, agent, project.path)
        return bool(task_workflow.generate(workflow, folder, project.path)) or seated
    except (workflows.WorkflowError, KeyError, roles.RoleFileError, steps.StepError) as exc:
        raise TurnRefused(f"the task's workflow cannot be used: {exc}") from None


def render_prompt(store: Store, prompt: str) -> str:
    """Replace {{result:<agent-id>}} with the last successful result of that agent (not a
    compaction):
    structured output whole as compact JSON (never cut: cut JSON is useless), text cut at
    RESULT_CHARS with a line naming its length and the result file.
    {{result:<agent-id>:full}} injects the text uncut. Unknown or unfinished agents are
    left as they are."""

    def substitute(match: re.Match[str]) -> str:
        agent_id = match.group(1)
        runs = AgentRuns.read(store, agent_id).answers()
        done = [r for r in runs if r.status is RunStatus.DONE]
        if not done:
            return match.group(0)
        last = done[-1]
        if last.structured is not None:
            return json.dumps(last.structured, ensure_ascii=False, separators=(",", ":"))
        text = last.result or ""
        if match.group(2) or len(text) <= RESULT_CHARS:
            return text
        path = config.result_file(last.id)
        where = f"; full text in {path}" if path.is_file() else ""
        return f"{text[:RESULT_CHARS]}\n[cut at {RESULT_CHARS} of {len(text)} chars{where}]"

    return RESULT_REF.sub(substitute, prompt)


def workflow_brief(store: Store, agent: Agent, role: roles.Role) -> str:
    """The `## Workflow` section (task_workflow.brief); a lead's ends with its project's
    earlier answers, which its questions line tells it to check before it asks. A chat on Auto's
    lead, before its pick, gets the pick's (core/auto_pick.py)."""
    if role.lead and workflow_picks.picking(store, agent.id):
        return auto_pick.brief(store, agent)
    brief = task_workflow.brief(store, agent)
    if brief and role.lead:
        brief += decisions.earlier_answers(store, agent.project)
    return brief


def ready_to_run(store: Store, agent: Agent, project: Project, lead: bool) -> str:
    """What the agent is told of the env files it works with and of the commands the owner
    confirmed: what sets up each worktree, and what runs the project."""
    told = (
        env_files.brief(store, agent, project, lead),
        setup_commands.brief(store, project),
        run_commands.brief(store, project),
    )
    return "\n\n".join(text for text in told if text)


IDENTITY_LINES = 15  # of the identity file given back to the agent


def identity_section(agent: Agent) -> str:
    """The Identity section of the agent's system prompt: where it keeps its identity file
    (config.identity_path) and, when there is one, the file's first IDENTITY_LINES lines.
    Given back at the start of every session, so the identity survives a compaction."""
    path = config.identity_path(agent.id)
    lines = [
        "## Identity",
        f"Keep `{path}` (5 to 15 lines: your role, owned paths, current focus) up to date;"
        " it is given back to you at the start of every session.",
    ]
    try:
        text = (Path(agent.cwd) / path).read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        text = ""
    if text:
        kept = text.splitlines()
        lines += kept[:IDENTITY_LINES]
        if len(kept) > IDENTITY_LINES:
            lines.append(f"[cut at {IDENTITY_LINES} lines]")
    return "\n".join(lines)


def system_prompt(
    agent: Agent,
    project: Project | None,
    role: roles.Role,
    *,
    attribution: bool = False,
    bot_coauthor: bool,
    trees: list[repo_trees.Tree] | None = None,
    workflow: str = "",
    team: str = "",
    memory: str = "",
    identity: str = "",
    runs: str = "",
    project_map: str = "",
) -> str:
    """The role prompt, the attribution rule and the agent's context, with the project's run
    commands (`runs`, run_commands.brief), then, when given, a task lead's workflow section
    (task_workflow.brief), its Team (bus.team_prompt), a lead's Project map (project_map.brief), its
    Memory (memory_section) and its Identity (identity_section)."""
    context = [
        f"You are agent `{agent.id}` (role: {agent.role})"
        + (f" in project `{project.name}`." if project else "."),
        f"Working directory: {agent.cwd}",
    ]
    if project and not project.git:
        context.append(folders.context(agent, project, trees, lead=role.lead))
    if agent.branch:
        context.append(
            f"You work on branch `{agent.branch}` in your own git worktree, "
            f"based on `{agent.base_ref}`. Never switch branches."
        )
    elif agent.base_ref and project and project.git:
        context.append(f"Your task's worktrees start from branch `{agent.base_ref}`.")
    if runs:
        context.append(runs)
    credit = roles.attribution(
        getattr(providers.PROVIDERS.get(agent.provider), "credit", None),
        on=attribution,
        bot_coauthor=bot_coauthor,
    )
    prompt = f"{role.prompt}\n\n{credit}" if credit else role.prompt
    sections = ["## Context\n" + "\n".join(context), workflow, team, project_map, memory, identity]
    return "\n\n".join([prompt, *filter(None, sections)])


def memory_section(store: Store, run_id: int, agent: Agent, project: Project | None) -> str:
    """The Memory section of the agent's system prompt (memory_prompt.py): user memory, and its
    project's project and private memory, routed by its owned paths; a curator's ends with
    what it consolidates (memories.curator_section). The entries it lists are recorded on the
    run (memories.record_received). Memory that cannot be read leaves the section out, with a
    note, and the turn goes on."""
    owned = json.loads(agent.owned_paths) if agent.owned_paths else None
    try:
        entries = memory_prompt.visible(project.path if project else None, owned)
    except (OSError, ValueError) as exc:  # ValueError: a file that is not UTF-8, say
        store.add_event(run_id, agent.id, "info", f"memory not read: {exc}")
        memories.record_received(store, run_id, [])
        return ""
    memories.record_received(store, run_id, memory_prompt.listed(entries))
    try:  # a curator's: what it consolidates into memory candidates
        curate = memories.curator_section(store, agent)
    except (OSError, ValueError) as exc:  # MemoryRefused is one
        store.add_event(run_id, agent.id, "info", f"memory log not read: {exc}")
        curate = ""
    return "\n\n".join(filter(None, [memory_prompt.section(entries), curate]))


def routed_skills(
    store: Store, run_id: int, agent: Agent, *, lead: bool = False, on: Sequence[str] = ()
) -> tuple[str, tuple[str, ...]]:
    """For an agent whose skills are routed (agents.skills): the system prompt section that
    preloads them, and every other skill of its working directory, to hide. Logs what was
    routed and its size against every skill's. A `lead` also gets the LEAD_SKILLS it can
    route, its working directory's or built in (skill_routing.py), never hidden, and in a
    project those of the capabilities its turn has (`on`). ("", ()) for an agent without routing
    or lead skills."""
    if agent.skills is None and not lead:
        return "", ()
    cwd = Path(agent.cwd)
    registry = skill_registry.scan(cwd)
    if lead:
        registry = skill_routing.with_built_in(registry)
    routable = skill_routing.routable(registry)
    wanted = list(skill_routing.LEAD_SKILLS)
    if agent.project is not None:
        wanted += [skill for name, skill in skill_routing.CAPABILITY_SKILLS.items() if name in on]
    extra = [name for name in wanted if name in routable] if lead else []
    claude = getattr(providers.PROVIDERS.get(agent.provider), "claude_skills", False)
    if agent.skills is None:
        loaded = skill_routing.preload(
            cwd, registry, extra, header=skill_routing.LEAD_HEADER, claude=claude
        )
        if not loaded.names:
            return "", ()
        note = f"skills preloaded for a lead: {', '.join(loaded.names)} ({loaded.tokens} tokens)"
        store.add_event(run_id, agent.id, "info", note)
        return f"\n\n{loaded.text}", ()
    chosen = json.loads(agent.skills)
    names = list(dict.fromkeys([*chosen, *extra]))
    loaded = skill_routing.preload(cwd, registry, names, claude=claude)
    every = skill_routing.tokens(registry, routable.keys())
    names = ", ".join(loaded.names) or "none"
    note = f"skills routed: {names} ({loaded.tokens} of {every} tokens)"
    if missing := [name for name in chosen if name not in loaded.names]:
        note += f"; not found in {cwd}: {', '.join(missing)}"
    store.add_event(run_id, agent.id, "info", note)
    hidden = sorted({skill.name for skill in registry.skills} - set(loaded.names))
    return (f"\n\n{loaded.text}" if loaded.text else ""), tuple(hidden)


def passed_env(registered: Iterable[providers.Provider]) -> tuple[str, ...]:
    """The variables passed on to the orchestrator's MCP server when set: what the runners
    it starts need to find and run the providers as this runner does (the config homes the
    `registered` providers name in `config_env`, plugin providers)."""
    homes = [name for provider in registered for name in getattr(provider, "config_env", ())]
    return (*dict.fromkeys(homes), "ORCH_PROVIDERS", capabilities.PLUGINS_ENV, "PYTHONPATH")


MCP_PASSED_ENV = passed_env(providers.PROVIDERS.values())


def mcp_server(agent: Agent) -> McpServer:
    passed = {name: os.environ[name] for name in MCP_PASSED_ENV if os.environ.get(name)}
    # So the sub-agents it starts can be signed for the desktop's browser tools; with the
    # secret in it, the entry goes in the turn's private file only.
    browser = preview.passed_env(agent)
    return McpServer(
        command=sys.executable,
        args=["-m", "agentd.mcp_server"],
        # The turn's variables are given here, not only inherited: Codex starts MCP servers
        # with a few variables only.
        env={
            "ORCH_HOME": str(config.home()),
            "ORCH_AGENT_ID": agent.id,
            "PATH": locate.search_path(),
            **passed,
            **browser,
            **issues.passed_env(agent),
            **config.turn_env(),
        },
        private=bool(browser),
    )


def session_gone(provider: providers.Provider, agent: Agent) -> bool:
    """Whether the agent's session is known not to exist any more (Provider.session_gone)."""
    check = getattr(provider, "session_gone", None)
    return bool(agent.session_id and check and check(agent))


def execute(
    store: Store, run: Run, agent: Agent, project: Project | None, retold: bool = False
) -> None:
    """Run the turn. `retold`: a second try in a new session, after the CLI answered that it
    no longer has the agent's (it had done nothing yet)."""
    # A sub-agent's runner inherits the mark of the lead's turn (through the lead's MCP
    # server); nothing this runner starts (git, hooks) may carry it. The turn's home
    # (config.TURN_HOME_ENV) stays: it says which instance this one runs under.
    os.environ.pop(TURN_ENV, None)
    # Nor the desktop's secret: kept in memory to sign the turn's browser tools (preview.py).
    preview.take_secret()
    project_path = project.path if project else None
    if project and folders.on_checkouts(store, agent, project):
        # As a lead in a single repository: no branch and no worktree until files are to be written.
        agent = dataclasses.replace(agent, cwd=project.path, branch=None)
    for note in worktrees.bring_back(store, agent):  # first: a role may be in one
        store.add_event(run.id, agent.id, "info", note)
        record.note(store, run, note)
    # Loaded before anything else is made on disk, so a role that is gone fails the turn first; a
    # task lead's is loaded again once its task's roles are written (task_roles).
    role = task_workflow.role_of(store, agent, project_path)
    provider = providers.get(agent.provider)
    if agent.owned_paths and not getattr(provider, "enforces_ownership", False):
        raise TurnRefused(OWNERSHIP_UNENFORCED.format(provider=agent.provider))
    by_answer = task_workflow.plans_by_answer(store, agent)
    if agent.plan_state and not (plans.holds(agent.provider) or by_answer):
        raise TurnRefused(PLAN_UNSUPPORTED.format(provider=agent.provider))
    kind = store.meta(run.id).kind
    compact = kind == COMPACT
    # An agent whose session is gone goes on in a new one, from a summary of its record. Not
    # a compaction: there is nothing left to compact, and the CLI's error says so.
    lost = retold or (not compact and session_gone(provider, agent))
    if lost:
        store.set_session(agent.id, None)
        agent = dataclasses.replace(agent, session_id=None)
        text = SESSION_LOST.format(provider=getattr(provider, "label", None) or agent.provider)
        store.add_event(run.id, agent.id, "info", text)
        record.note(store, run, text)
    began = now()
    timeline = AgentRuns.read(store, agent.id)
    recorded = timeline.usage
    before = timeline.context_now(agent.session_id)
    if compact and getattr(provider, "compact_needs_size", False) and compact_limit(before) is None:
        # Checked when it was queued, but e.g. a compaction just before left it unknown.
        store.add_event(run.id, agent.id, "error", SIZE_UNKNOWN)
        store.finish_run(run.id, RunStatus.FAILED, error=SIZE_UNKNOWN)
        return
    if project and agent.owns_copy and not Path(agent.cwd).exists():
        for note in folders.make_copy(store, agent, project):
            store.add_event(run.id, agent.id, "info", note)
            record.note(store, run, note)
    elif (
        project
        and agent.owns_worktree
        and not agent.owns_copy
        and git.ensure_initial_commit(project.path)
    ):
        note = "the repository had no commits: created an empty initial commit to branch from"
        store.add_event(run.id, agent.id, "info", note)
    trees = folders.repo_worktrees(store, agent, project) if project else []
    writable = prepare_workspace(agent, project, trees)
    if handover := steps.handover_dir(store, agent):
        writable.append(handover)
        if agent.plan_state or by_answer:  # its plan is no work of the step's, to be committed
            keep_out_of_git(Path(agent.cwd), [f".agents/tasks/{agent.id}"])
    if task_roles(store, agent, project):
        role = task_workflow.role_of(store, agent, project_path)
    scratch = config.run_dir(run.id)
    scratch.mkdir(exist_ok=True)
    try:
        set_up = worktree_setup.before_turn(store, run, agent, project, trees, compact=compact)
    except worktree_setup.NotSetUp as exc:
        raise TurnRefused(str(exc)) from None
    resolved = loadout.resolve(
        role,
        project.path if project else None,
        warn=lambda text: store.add_event(run.id, agent.id, "info", text),
    )
    if compact:  # the CLI's own `/compact` is a slash command; the rest of the loadout stays
        resolved = dataclasses.replace(resolved, slash_commands=True)
    # Whatever the role or a loadout file grants. A planning turn in plan mode needs its own.
    if steps.reads_only(store, agent) or (agent.plan_state and by_answer):
        resolved = dataclasses.replace(resolved, tools=read_only.tools(resolved.tools))
    # Every kind of turn, compactions too: one is a turn of the same session, and the same
    # tools keep its prompt cache (an "off" wiring must reach it as well).
    granted = capabilities.resolve(store, agent)
    held = connection_access.held(granted)
    preloaded, hidden = routed_skills(store, run.id, agent, lead=role.lead, on=granted.on)
    if not compact:
        done_means.turn_starts(store, agent)
        git_steps.note(store, run.id, agent)  # before the brief, which says who commits
    # Every process the CLI starts inherits this mark, also those that leave its session.
    token = f"{run.id}-{uuid.uuid4().hex}"
    mark = f"{TURN_ENV}={token}"
    # A notification carries child output: data, never {{result:…}} references; so do the
    # team messages this turn took (Store.claim_inbox). A compaction's prompt must reach
    # the CLI exactly as it is (`/compact …`) and took none.
    prompt = run.prompt if kind in (NOTIFICATION, COMPACT) else render_prompt(store, run.prompt)
    inbox = [] if compact else messages.delivered_by(store, run.id)
    if inbox:
        prompt = messages.with_messages(inbox, prompt)
        senders = ", ".join(dict.fromkeys(m.sender_id for m in inbox))
        if not retold:
            store.add_event(
                run.id, agent.id, "info", f"delivered {len(inbox)} message(s) from {senders}"
            )
    if lost or not (compact or getattr(provider, "resumes", True)):
        prompt = record.with_summary(record.summary(store, agent, run.id), prompt)
    if set_up:
        prompt = f"{prompt}\n\n{set_up}"
    identity = identity_section(agent)
    allowed = approvals.allowed(store, agent)
    attribution = settings.attribution(store)
    ctx = RunContext(
        agent=agent,
        prompt=prompt,
        system_prompt=system_prompt(
            agent,
            project,
            role,
            trees=trees,
            attribution=attribution,
            bot_coauthor=settings.bot_coauthor(store),
            workflow=workflow_brief(store, agent, role),
            team=bus.team_prompt(store, agent),
            memory=memory_section(store, run.id, agent, project),
            identity=identity,
            runs=ready_to_run(store, agent, project, role.lead) if project else "",
            project_map=project_map.brief(store, project) if project and role.lead else "",
        )
        + preloaded,
        scratch=scratch,
        identity=identity,
        attribution=attribution,
        mcp=mcp_server(agent),  # every agent; one that is not a lead gets the messaging tools
        lead=role.lead or task_workflow.step_starts_agents(store, agent),
        output_schema=None if compact else run.output_schema,
        writable_dirs=writable,
        loadout=resolved,
        compact_below=compact_limit(before) if compact else None,
        wirings=granted.wirings,
        mcp_config=config.mcp_config_file(run.id),
        hidden_skills=hidden,
        planning=None if compact else planning(store, agent, scratch),
        # A provider that enforces owned paths runs PreToolUse guards (claude.py), the
        # commit guard among them; elsewhere the system prompt alone says who commits.
        no_commit=getattr(provider, "enforces_ownership", False)
        and task_workflow.commits_refused(store, agent),
        stop_hook=() if compact else tuple(done_means.stop_hook(store, run.id, agent) or ()),
        may=approvals.level(store, agent),
        held=held,
        allowed_commands=tuple(sorted(each.what for each in allowed if each.command)),
        protected_branches=tuple(branch_flow.protected_in(store, project)) if project else (),
        **settings.resolve(store, agent, role),
    )
    invocation = provider.invocation(ctx)
    ports = chat_ports.environment(store, agent.id)
    # Fail closed: a server whose variables the CLI would not get is left out of the turn.
    # A key of a server goes in the turn's private file only, and nothing kept of the turn has it.
    keys = mcp_keys.take(store, wired_servers(granted.wirings))
    redact.hide(keys.secrets())
    env = _child_env(invocation, agent, token, ports)
    granted, unset = without_unset_servers(granted, env, keys)
    if unset or keys.values:
        held = connection_access.held(granted)
        ctx = dataclasses.replace(ctx, wirings=granted.wirings, held=held)
        invocation = provider.invocation(ctx)
    if held and not invocation.asks:  # a provider that says it holds them, and does not
        raise TurnRefused(CALLS_UNHELD.format(provider=agent.provider))
    outside = connection_access.calls(
        store, agent, run.id, granted, planning=bool(agent.plan_state) and not compact
    )
    noted_capabilities = note_capabilities(store, run.id, agent.id, granted, timeline, unset)
    left_out = {name: f"{connections.SKIPPED}: {why}" for name, why in unset.items()}
    connection_ops.turn_began(store, run, agent, left_out)
    given = set(wired_servers(granted.wirings))  # the servers the turn has from capabilities
    plain_ctx = dataclasses.replace(ctx, loadout=dataclasses.replace(ctx.loadout, memory=False))
    # Owned paths and plan review have no fallback: their canary is tried on every turn.
    unguarded = not agent.owned_paths and ctx.planning is None and not ctx.no_commit
    if invocation.canary is not None and unguarded and hooks_known_off(agent):
        invocation = _plain(provider, plain_ctx)
    note_invocation(store, run.id, agent.id, invocation)

    stderr_path = scratch / STDERR_FILE
    last_text, results, errors, reported_model, session_id = "", [], [], None, None
    # The size after the last model request (None after a compaction no request followed),
    # a compaction seen, and the context window per model from the results.
    context: Usage | None = None
    first_context: Usage | None = None  # the run's first model request
    compaction: Usage | None = None
    windows: dict[str, int] = {}
    acted = False  # it said something or used a tool
    answered = False  # a result answering the prompt (not a background-task notification)
    called: dict[str, float] = {}  # when each tool call began, by its id
    copy = None if compact else folders.copy_of(store, agent)
    taking = copies.Turn(
        copy, agent.id, run.id, lambda text: store.add_event(run.id, agent.id, "info", text)
    )
    files = (
        None
        if compact
        else edits.Files(agent.cwd, copy, taking.start, [tree.path for tree in trees])
    )
    in_repos = repo_trees.Turn(store, trees, agent.id)
    commands: set[str] = set()  # the calls that run one, by id: any of them may change files
    refused: Ask | None = None  # what the turn stops for, to ask the owner
    waiting: list[Ask] = []  # calls to a connection, until the CLI says what tools it offers
    decide_by = 0.0
    hooks = invocation.hooks  # cuadrilla's own, in a turn where nobody else's may run
    told = False  # the prompt is sent
    guarded = hooks is None or compact  # its hooks are seen to run (a compaction calls no tool)

    def run_hook(call: HookCall) -> None:
        """Run it aside: a Stop hook may take as long as the project's tests."""
        nonlocal guarded
        assert hooks is not None
        guarded = guarded or call.hook == PROOF
        env = _child_env(invocation, agent, token, ports)
        threading.Thread(
            target=lambda: tell(
                child, hooks.answer(call.id, call.hook, call.input, env, str(agent.cwd)), more=True
            ),
            daemon=True,
        ).start()

    def hold(ask: Ask) -> None:
        """Ask the CLI what the connection's tools are now, which decides the call."""
        nonlocal decide_by
        waiting.append(ask)
        request = getattr(provider, "tools_request", None)
        if request is None:
            return decide(None)
        decide_by = time.monotonic() + TOOLS_SECONDS
        tell(child, request(), more=True)

    def decide(offered: dict[str, list[dict[str, Any]]] | None) -> None:
        """Answer the calls that wait (outside_changes.py)."""
        while waiting:
            ask = waiting.pop(0)
            found = outside.decide(ask, offered) if refused is None else None
            if found is None:  # the turn stops: nothing more of it runs
                line = provider.answer_ask(ask, False)
            else:
                line = provider.answer_ask(ask, found.allowed, found.why)
            tell(child, line, more=True)

    def handle(event: Event) -> None:
        nonlocal session_id, reported_model, noted_capabilities, context, first_context
        nonlocal compaction, answered, last_text, acted, refused, told
        if hooks and event.kind == HOOKS_TAKEN:
            if event.is_error or hooks.foreign.exists():
                raise TurnRefused(OTHERS_ANSWER)
            told = True
            tell(child, invocation.stdin, more=True)
            return
        if event.kind == HOOK_CALL:
            if hooks and event.hook:
                run_hook(event.hook)
            return
        begun = told and event.kind == "session" and not prompt.startswith("/")  # a built-in
        if not guarded and (begun or event.kind == "tool"):  # command takes no prompt
            raise TurnRefused(HOOKS_UNSEEN)
        if event.session_id:
            store.set_session(agent.id, event.session_id)
            session_id = event.session_id
        if event.kind == "session":
            reported_model = event.model or reported_model
            if given and event.mcp is not None:
                noted_capabilities = note_server_statuses(
                    store, run.id, noted_capabilities, given, event.mcp
                )
                seen = {name: status for name, status in event.mcp.items() if name in given}
                connection_ops.turn_began(store, run, agent, seen)
            return
        if event.kind == SIGN_IN:
            if event.text in given:
                connection_ops.ran_out(store, run, agent, event.text)
            return
        if event.kind == MCP_TOOLS:
            decide(event.offered)
            return
        if event.kind == ASK and event.ask and event.ask.id and outside.target(event.ask.tool):
            hold(event.ask)
            return
        if event.kind == ASK and event.ask and event.ask.id and ctx.planning:
            # As without a connection, when nothing answers it: the planning goes on.
            tell(child, provider.answer_ask(event.ask, False, WHILE_PLANNING), more=True)
            return
        if event.kind == ASK and event.ask:
            # Once the turn stops, nothing more of it runs.
            asked = dataclasses.replace(event.ask, what=redact.conceal(event.ask.what))
            known = asked in allowed and refused is None
            if event.ask.id is not None:  # the CLI waits for the answer
                tell(child, provider.answer_ask(event.ask, known), more=True)
            if not known:
                refused = refused or asked
            elif event.ask.id is None:  # not asked again: the answer would change nothing
                store.add_event(run.id, agent.id, "info", STILL_REFUSED)
            return
        if event.kind == "context":
            context = event.usage
            first_context = first_context or event.usage
            return
        if event.kind == "compact":
            compaction, context = event.usage, None
            store.add_event(run.id, agent.id, "info", event.text)
            return
        if event.kind == CHECKLIST:
            if event.checklist and not compact:
                checklists.update(store, run, event.checklist, session_id or agent.session_id)
            return
        if event.kind in ("result", NOTIFICATION_RESULT):
            windows.update(event.windows or {})
            results.append(event)
            answered = answered or event.kind == "result"
            return
        if event.kind == "text":
            last_text, acted = event.text, True
            if not compact:
                record.reply(store, run, event.text)
        if event.kind == "tool" or event.call:
            acted = True
            if files:
                call = event.call or tool_of(event.text)
                complete_call(call, files, called)
                record.tool(store, run, call)
                in_repos.saw(call)
                if copy and wrote(call, commands):
                    taking.changed(edited_files(call))
        if event.kind == TOOL_DONE:
            return
        if event.kind == "error":
            errors.append(event.text)
        store.add_event(run.id, agent.id, event.kind, event.text)

    with (
        taking,  # the last snapshot, once the turn's processes are gone
        # Removed when the block ends, however it ends: by then the turn's processes are.
        PrivateFiles(store, run.id, invocation.private_files) as private,
        concealed_file(stderr_path),
        open(scratch / "stream.jsonl", "w", encoding="utf-8") as raw,
        open(stderr_path, "w", encoding="utf-8") as stderr,
    ):
        if inbox:  # given to the CLI now: a turn that ended before this gave them back
            messages.mark_handed(store, run.id)
        child = _start(invocation, agent, token, stderr, ports)
        if invocation.canary is not None:
            try:
                outcome = wait_for_canary(child, invocation.canary)
                if outcome == HOOKS_OFF:  # it has read no prompt yet: nothing ran unguarded
                    end_turn(child, mark)
            except BaseException:
                end_turn(child, mark)
                raise
            if outcome == HOOKS_OFF and agent.owned_paths:  # no turn without the guard
                slow = invocation.canary.exists()
                raise TurnRefused(OWNERSHIP_SLOW if slow else OWNERSHIP_NEEDS_HOOKS)
            if outcome == HOOKS_OFF and ctx.planning:  # nor without the plan's
                raise TurnRefused(PLAN_SLOW if invocation.canary.exists() else PLAN_NEEDS_HOOKS)
            if outcome == HOOKS_OFF and ctx.no_commit:  # nor without the commit guard
                raise TurnRefused(COMMIT_SLOW if invocation.canary.exists() else COMMIT_NEEDS_HOOKS)
            # EXITED: no relaunch; the turn fails below with the CLI's own error.
            if outcome == HOOKS_RAN:
                note_hooks(store, run.id, agent.id, off=False)
            elif outcome == HOOKS_OFF and invocation.canary.exists():
                # It came while the CLI was being ended: a slow start, not hooks being off.
                # This turn goes on without memory; the next one tries again.
                store.add_event(run.id, agent.id, "info", MEMORY_SLOW)
            elif outcome == HOOKS_OFF:
                note_hooks(store, run.id, agent.id, off=True)
            if outcome == HOOKS_OFF:
                for pipe in (child.stdin, child.stdout):
                    if pipe:
                        pipe.close()
                noted, invocation = invocation, _plain(provider, plain_ctx)
                note_invocation(store, run.id, agent.id, invocation, noted)
                private.write(invocation.private_files)
                child = _start(invocation, agent, token, stderr, ports)
        assert child.stdin and child.stdout
        lines: queue.Queue[str | None] = queue.Queue()
        reader = threading.Thread(target=_pump, args=(child.stdout, lines), daemon=True)
        reader.start()
        known: dict[int, tuple[int, int]] = {}
        try:
            stream = turn_stream(provider)  # in here: a failure ends the started CLI
            if hooks:  # the prompt waits until nobody else can answer for the owner
                tell(child, hooks.opening(), more=True)
            else:
                tell(child, invocation.stdin, more=invocation.asks)
            opened_by = time.monotonic() + canary_seconds()
            eof, exited_at, stop_by = False, None, None
            while True:
                if hooks and not told and time.monotonic() >= opened_by and child.poll() is None:
                    raise TurnRefused(HOOKS_SLOW)
                if waiting and time.monotonic() >= decide_by:
                    decide(None)
                if refused:
                    # The CLI that asked ends the turn itself, with its cost; no other does.
                    stop_by = stop_by or time.monotonic() + ASKED_GRACE_SECONDS
                    if refused.id is None or time.monotonic() >= stop_by:
                        break
                try:
                    line = lines.get(timeout=0.5)
                except queue.Empty:
                    if child.poll() is None:
                        continue
                    # Exited, but something it started may hold its stdout open: once
                    # nothing more arrives, stop waiting for an end of file.
                    exited_at = exited_at or time.monotonic()
                    if time.monotonic() - exited_at >= QUIET_AFTER_EXIT_SECONDS:
                        break
                    continue
                if line is None:
                    eof = True
                    break
                exited_at = None
                # A stop waits for the line to be handled: after a lead's answer it only
                # ends the turn sooner, and the answer is kept.
                with _stop_noted() as stopped:
                    said = redact.conceal(line)
                    raw.write(said)
                    raw.flush()
                    # What it asks leave for is answered with its input as it was.
                    for event in stream.feed(line if asks_leave(line) else said):
                        handle(event)
                    if answered:  # it asks nothing any more: the CLI ends once stdin does
                        with contextlib.suppress(OSError):
                            child.stdin.close()
                    if answered and role.lead:
                        # A lead's turn ends with its answer: a background command it left
                        # running must not keep it unreachable (the CLI would stay alive
                        # and answer again when the command ends). What the turn started
                        # is noted now, while the CLI still links it. A stop from now on
                        # waits for the answer to be stored (launcher.stop_runs).
                        store.mark_ending(run.id)
                        known = turn_processes(_live_pid(child), mark)
                        code = finish_lead_turn(child, mark, known, stopped)
                if answered and role.lead:
                    break
                if stopped:
                    raise Stopped
            if not (answered and role.lead):  # a lead's turn ended above, with its answer
                if eof and not refused:
                    code = child.wait()
                else:  # the CLI is gone, or refused what it needs; end what is left of the turn
                    end_turn(child, mark)
                    code = child.returncode
            # The stream has ended (for a lead: with its answer) and the exit code is known;
            # what the stream reports now counts before anything is concluded below.
            for event in stream.finish(code):
                handle(event)
        except BaseException:
            end_turn(child, mark, known)
            raise
        finally:
            reader.join(timeout=2)
            if not reader.is_alive():
                child.stdout.close()
            in_repos.end()

    result = combine_results(results)
    if agent.session_id and not (acted or compact) and (code or (result and result.is_error)):
        said = [result.text if result else "", *errors, stderr_reason(provider, stderr_path)]
        lost_session = getattr(provider, "lost_session", None)
        if lost_session and lost_session("\n".join(said)):
            execute(store, run, agent, project, retold=True)
            return
    # A run without a result (the CLI died) reports no window: the model's known one.
    known = {u.model: u.context_window for u in recorded.values() if u.model and u.context_window}
    measured = measured_context(context, compaction, {**known, **windows}, first_context)
    context_after = getattr(provider, "context_after", None)
    if context_after and session_id:
        read = context_after(session_id, began)
        if read and read.compact_trigger and compaction is None:
            read.compact_pre_tokens = before.context_tokens if before else None
            read.compact_post_tokens = read.context_tokens
            store.add_event(run.id, agent.id, "info", compaction_note(read))
        measured = read or measured
    usage = record_usage(store, run, agent, result, reported_model, session_id, measured)
    cost = usage.cost_usd if usage else None
    if cost is not None:
        check_budgets(store, agent.id)
    if compact and result and not result.is_error and code == 0 and not measured.compact_trigger:
        # Nothing was compacted, e.g. "/compact isn't available in this environment." (or
        # a Codex model's no-op reply, which must not read as success).
        answer = one_line(result.text or last_text)
        failure = NOT_COMPACTED + (f" (the CLI answered: {answer})" if answer else "")
        result = dataclasses.replace(result, text=failure, is_error=True)
    submitted = None  # the note on a plan it submitted, which its reviewer must hear of
    if ctx.planning and ctx.planning.record.exists():  # its plan awaits review
        path = ctx.planning.record.read_text(encoding="utf-8")
        submitted, _ = plans.submitted(store, store.get_agent(agent.id) or agent, path)
        store.add_event(run.id, agent.id, "info", submitted)
        if result and not result.is_error and code == 0:
            result = dataclasses.replace(result, text=submitted)
    elif by_answer and not compact and not refused and code == 0 and result and not result.is_error:
        answer = result.text or last_text  # the plan itself, which stays in the chat
        if path := plans.from_answer(store, agent, run.id, answer):
            note = plans.submitted(store, store.get_agent(agent.id) or agent, path)[0]
            store.add_event(run.id, agent.id, "info", note)
            record.note(store, run, note)
    if refused:  # the owner is asked in the Inbox, and the answer starts the next turn
        text = approvals.stopped(approvals.ask(store, agent, refused))
        result = dataclasses.replace(
            result or Event("result"), text=text, is_error=False, structured=None
        )
        code = 0
    if result and not result.is_error and code == 0:
        text = compact_summary(measured) if compact else result.text or last_text
        structured = result.structured
        if structured is None and run.output_schema:
            try:
                structured = json.loads(text)
            except json.JSONDecodeError:
                structured = None
        if text != last_text:  # otherwise the activity log already ends with it
            store.add_event(run.id, agent.id, "result", text)
            if text and not compact:
                record.reply(store, run, text)
        write_result(store, run, scratch, text, structured)
        if not compact:  # queued while this turn still holds the agent: nothing comes first
            queue_auto_compaction(store, run.id)
        store.finish_run(run.id, RunStatus.DONE, result=text, structured=structured, cost_usd=cost)
        return
    error = (
        (result.text if result else "")
        or "; ".join(errors)
        or stderr_reason(provider, stderr_path)
        or f"{invocation.argv[0]} exited with code {code} without a result"
    )
    if submitted:  # a failed turn still reaches a lead through its error
        error = f"{error}\n{submitted}"
    store.add_event(run.id, agent.id, "error", error)
    write_result(store, run, scratch, last_text or error, None)
    store.finish_run(run.id, RunStatus.FAILED, error=error, result=last_text or None, cost_usd=cost)


SESSION_LOST = (
    "The {provider} session of this chat no longer exists: a new one started from a summary of"
    " the chat's record"
)


def asks_leave(line: str) -> bool:
    """Whether the line of a CLI's stream is a request that waits for an answer; not one that only
    quotes such a line, as a tool's result may."""
    if '"control_request"' not in line:
        return False
    try:
        data = json.loads(line)
    except ValueError:
        return False
    return isinstance(data, dict) and data.get("type") == "control_request"


@contextlib.contextmanager
def concealed_file(path: Path) -> Iterator[None]:
    """Takes the turn's keys (redact.hide) out of a file that the CLI wrote itself, once it is
    closed."""
    try:
        yield
    finally:
        with contextlib.suppress(OSError):
            text = path.read_text(encoding="utf-8", errors="replace")
            if (clean := redact.conceal(text)) != text:
                path.write_text(clean, encoding="utf-8")


CALLS_UNHELD = (
    "{provider} takes MCP servers but does not ask before their calls: turn them off for this"
    " agent, or use another provider"
)
OTHERS_ANSWER = (
    f"this turn has a connection, and hooks that aren't {config.PROJECT_NAME}'s would run in it: they could"
    " confirm a change in your place, so the turn did not start. Settings that an organization"
    " manages on this computer can cause it. Set what agents may do with the connection to nothing"
    " to go on without it"
)
HOOKS_UNSEEN = (
    f"this turn has a connection, and Claude Code did not run {config.PROJECT_NAME}'s own hooks in it, which"
    " hold what the agent may change: the turn was stopped"
)
HOOKS_SLOW = (
    f"Claude Code started too slowly to prove that only {config.PROJECT_NAME}'s hooks run in this turn, which has"
    " a connection: send the message again. A change you had confirmed for it asks again"
)
TOOLS_SECONDS = 10.0  # for the CLI's answer to what tools its MCP servers offer
WHILE_PLANNING = "Not while you plan. Go on without it, and put it in the plan if it is needed."
STILL_REFUSED = "the program refused this although the owner allowed it in this chat"
ASKED_GRACE_SECONDS = 10.0  # a CLI that was refused what it asked for ends its turn in this time


_TELLING = threading.Lock()


def tell(child: subprocess.Popen[str], text: str, more: bool = False) -> None:
    """Write to the CLI's stdin, and close it unless there may be `more`; a CLI that has exited
    is told nothing."""
    assert child.stdin
    # ValueError: its stdin is closed. OSError: it exited. A hook's answer comes from its thread.
    with _TELLING, contextlib.suppress(OSError, ValueError):
        child.stdin.write(text)
        child.stdin.flush()
        if not more:
            child.stdin.close()


def complete_call(call: ToolCall, files: edits.Files, called: dict[str, float]) -> None:
    """Add what the CLI did not report: how long a call took whose outcome comes apart from it
    (`called`: when each began, by id), and what an edit changed in its files."""
    if call.name is not None:
        if call.id:
            called[call.id] = time.monotonic()
    elif call.duration_ms is None and call.id in called:
        call.duration_ms = round((time.monotonic() - called.pop(call.id)) * 1000)
    call.edits = [files.edited(edit) for edit in call.edits]


def wrote(call: ToolCall, commands: set[str]) -> bool:
    """Whether the call has ended and may have changed files: an edit, or a command, whose
    outcome can come apart from it (`commands`: the ids of those seen)."""
    if isinstance(call.input, dict) and "command" in call.input and call.id:
        commands.add(call.id)
    return bool(call.edits) or (call.ok is not None and call.id in commands)


def edited_files(call: ToolCall) -> str:
    """What a snapshot taken after the call says it holds."""
    return f"Edited {', '.join(e.path for e in call.edits)}" if call.edits else "After a command"


def tool_of(text: str) -> ToolCall:
    """The tool call of a provider that reports only a line: `<name> <input>`."""
    name, _, given = text.partition(" ")
    return ToolCall(name, given)


def stderr_reason(provider: providers.Provider, path: Path) -> str:
    """Why a turn failed, from its CLI's stderr: as the provider reads it (`failure`), else
    the end of it."""
    text = path.read_text(encoding="utf-8", errors="replace")
    read = getattr(provider, "failure", None)
    return (read(text) or "") if read else text.strip()[-1500:]


def note_invocation(
    store: Store,
    run_id: int,
    agent_id: str,
    invocation: Invocation,
    noted: Invocation | None = None,
) -> None:
    """Log the provider's notes on the turn's invocation, as info lines; on a relaunch
    only those the invocation `noted` before it did not have."""
    for note in invocation.notes:
        if noted is None or note not in noted.notes:
            store.add_event(run_id, agent_id, "info", note)


def note_capabilities(
    store: Store,
    run_id: int,
    agent_id: str,
    granted: capabilities.Resolution,
    timeline: AgentRuns,
    unset: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Record what the turn has of the capabilities on the run; note it in the log when it
    differs from the agent's previous recorded turn (a first turn: when something is on
    or skipped). `timeline`: the agent's runs as read before this one was recorded.
    `unset`: the MCP servers left out for a variable that is not set (without_unset_servers),
    whose status is recorded at once under `mcp`; the others' come with the CLI's report
    (note_server_statuses). Returns the record."""
    record = granted.record()
    if unset or wired_servers(granted.wirings):
        skipped = (unset or {}).items()
        record[MCP_KEY] = {name: f"{capabilities.SKIPPED}: {why}" for name, why in skipped}
    store.set_run_capabilities(run_id, record)
    earlier = sorted(
        (other for other in timeline.runs if other.id != run_id and other.id in timeline.meta),
        key=lambda other: (other.started_at or "", other.id),
    )
    previous = capabilities.previous_record(
        timeline.meta[other.id].capabilities for other in earlier
    )
    # What was on and skipped, not the statuses the servers reported.
    noted = {key: record[key] for key in ("on", "skipped")}
    if previous is not None:
        previous = {key: previous.get(key) for key in ("on", "skipped")}
    if previous == noted or (previous is None and not (record["on"] or record["skipped"])):
        return record
    store.add_event(run_id, agent_id, "info", capabilities.describe_record(record))
    return record


# The key of a turn's record (run_meta.capabilities) with its MCP servers' statuses:
# {"<server name>": "<status>"} for each server it had from its capabilities, as the CLI
# reported it when it started (Claude: `connected`, `failed`, `needs-auth`, …), or
# `skipped: <why>` for one left out (without_unset_servers). A server the CLI did not
# report (it failed first, or does not list it) has no entry.
MCP_KEY = "mcp"


def note_server_statuses(
    store: Store, run_id: int, record: dict[str, Any], given: set[str], reported: dict[str, str]
) -> dict[str, Any]:
    """Add the statuses the CLI reported for the turn's servers `given` (not `orch`, not a
    server of its own such as `claude-in-chrome`) to the run's record; returns the record."""
    statuses = dict(record.get(MCP_KEY) or {})
    statuses.update({name: status for name, status in reported.items() if name in given})
    record = {**record, MCP_KEY: statuses}
    store.set_run_capabilities(run_id, record)
    return record


def unset_note(names: list[str]) -> str:
    """`DOCS_DB_URL is not set`; `A, B are not set`."""
    return f"{', '.join(names)} {'is' if len(names) == 1 else 'are'} not set"


def without_unset_servers(
    granted: capabilities.Resolution,
    env: dict[str, str],
    keys: mcp_keys.Taken = mcp_keys.NONE,
) -> tuple[capabilities.Resolution, dict[str, str]]:
    """The resolution without the MCP servers that reference a variable `env` (what the
    CLI's process gets) does not have, and {server name: why} for those. Their capability
    is skipped with the note why (the turn's log line says it); a wiring left without
    servers brings no MCP tools (no ToolSearch for it), and one left with nothing is
    dropped. A variable with a key (`keys`) is set, and its value is put in the server's entry; a
    server whose key could not be read is left out too. Nothing changes without keys when every
    server's variables are set."""
    unset = dict(keys.problems)
    for name, entry in wired_servers(granted.wirings).items():
        have = {*env, *keys.values.get(name, {})}
        if missing := [ref for ref in server_references(entry) if ref not in have]:
            unset.setdefault(name, unset_note(missing))
    if not unset and not keys.values:
        return granted, {}
    wirings = []
    for wiring in granted.wirings:
        kept = {
            name: mcp_keys.filled(e, keys.values[name]) if name in keys.values else e
            for name, e in wiring.mcp_servers.items()
            if name not in unset
        }
        if kept != wiring.mcp_servers:
            wiring = dataclasses.replace(
                wiring, mcp_servers=kept, mcp_tools=wiring.mcp_tools and bool(kept)
            )
        if wiring != Wiring():
            wirings.append(wiring)
    items = tuple(
        dataclasses.replace(item, state=capabilities.SKIPPED, note=unset[server])
        if item.kind == mcp.KIND
        and item.state == capabilities.ON
        and (server := mcp.server_name(item.name)) in unset
        else item
        for item in granted.items
    )
    return capabilities.Resolution(items, tuple(wirings)), unset


PRIVATE_RUN_FILE = re.compile(r"^mcp-(\d+)\.json\Z")  # config.mcp_config_file


class PrivateFiles:
    """Writes a turn's private files (Invocation.private_files) and removes them on exit.

    Each is created with mode 0600 (set as it is created, never widened) in
    config.private_dir (0700), after removing whatever is at its path: a leftover of a
    runner that was killed (SIGKILL, a crash) is never reused. When one is written, the
    leftovers of other runs that are no longer active are removed as well, so they cannot
    pile up."""

    def __init__(self, store: Store, run_id: int, files: dict[Path, str]) -> None:
        self.store, self.run_id, self.files = store, run_id, files
        self.paths: set[Path] = set()

    def __enter__(self) -> PrivateFiles:
        try:
            self.write(self.files)
        except BaseException:  # the `with` body never runs, nor __exit__: remove them here
            self.__exit__()
            raise
        return self

    def __exit__(self, *exc: object) -> None:
        for path in self.paths:
            with contextlib.suppress(OSError):
                path.unlink(missing_ok=True)

    def write(self, files: dict[Path, str]) -> None:
        for path, content in files.items():
            self.paths.add(path)
            config.write_private_file(path, content)
        if files:
            try:
                self.sweep()
            except Stopped:
                raise
            except Exception as exc:  # leftovers wait for the next turn; this one goes on
                print(f"removing other runs' private files failed: {exc!r}", file=sys.stderr)

    def sweep(self) -> None:
        """Remove the files of other runs that are not active (their runner was killed)."""
        with contextlib.suppress(OSError):
            for path in config.private_dir().iterdir():
                found = PRIVATE_RUN_FILE.match(path.name)
                if not found or int(found.group(1)) == self.run_id:
                    continue
                other = self.store.get_run(int(found.group(1)))
                if other is None or not other.status.active:
                    path.unlink(missing_ok=True)


CANARY_SECONDS = 15.0  # the CLI's SessionStart hooks run within about 0.2 s of its start
CANARY_ENV = "ORCH_CANARY_SECONDS"  # overrides CANARY_SECONDS (tests)
HOOKS_RAN, HOOKS_OFF, EXITED = "ran", "off", "exited"
RECHECK_SECONDS = 24 * 3600  # a record of hooks being off is trusted this long
MEMORY_OFF = (
    "memory writes are off: hooks are disabled by settings or policy, so the guard that "
    "keeps Write/Edit inside the memory directory cannot run; turns run without them and "
    "check again in a new session or after a day"
)
MEMORY_ON = "memory writes are on again: hooks run in this session"
MEMORY_SLOW = (
    "memory writes are off for this turn: the CLI started too slowly to prove that its hooks "
    "run; the next turn tries again"
)
OWNERSHIP_NEEDS_HOOKS = (
    "this agent's owned paths are enforced by a Claude Code hook, and hooks are disabled by "
    "settings or policy in this session: the turn did not start, so nothing ran unguarded"
)
OWNERSHIP_UNENFORCED = (
    "this agent has owned paths, and {provider} cannot enforce them: the turn did not start; "
    "move the agent to a provider that can (claude)"
)
PLAN_NEEDS_HOOKS = (
    "this agent's plan is held for review by a Claude Code hook, and hooks are disabled by "
    "settings or policy in this session: the planning turn did not start"
)
PLAN_UNSUPPORTED = (
    "this agent is in plan review, and {provider} cannot hold a plan for review: the turn did "
    "not start; move the agent to a provider that can (claude)"
)
PLAN_SLOW = (
    "the CLI started too slowly to prove that the hook holding this agent's plan runs: the "
    "planning turn did not start; send the message again"
)
COMMIT_NEEDS_HOOKS = (
    "the task's workflow has its lead commit, which a Claude Code hook enforces for this "
    "agent, and hooks are disabled by settings or policy in this session: the turn did not "
    "start, so nothing ran unguarded"
)
COMMIT_SLOW = (
    "the CLI started too slowly to prove that the hook refusing this agent's commits runs: "
    "the turn did not start; send the message again"
)
OWNERSHIP_SLOW = (
    "the CLI started too slowly to prove that the hook enforcing this agent's owned paths "
    "runs: the turn did not start; send the message again"
)


def planning(store: Store, agent: Agent, scratch: Path) -> Planning | None:
    """The turn's plan review, for an agent planning or waiting for its review: until it is
    approved, every turn of the agent runs in plan mode. None on a program without one, where the
    turn's answer is the plan."""
    if agent.plan_state not in (plans.PLANNING, plans.REVIEW) or not plans.holds(agent.provider):
        return None
    return Planning(
        agent_id=agent.id,
        plans_dir=plans.plans_dir(store, agent),
        setting=plans.relative_plans_dir(store, agent),
        record=scratch / plans.RECORD,
    )


def _plain(provider: Any, ctx: RunContext) -> Invocation:
    invocation = provider.invocation(ctx)
    if invocation.canary is not None:
        raise RuntimeError(f"{provider.name} keeps memory on without hooks")
    return invocation


def hooks_record(agent_id: str) -> Path:
    """Where the runner notes that an agent's hooks were off (absent: not known to be)."""
    return config.home() / "hooks-off" / f"{re.sub(r'[^\w.-]', '_', agent_id)}.json"


def hooks_known_off(agent: Agent) -> bool:
    """A fresh record says this agent's hooks are off: launch without memory, no canary.
    A new session, or a record older than RECHECK_SECONDS, tries the canary again."""
    if agent.session_id is None:
        return False
    try:
        checked = float(json.loads(hooks_record(agent.id).read_text(encoding="utf-8"))["checked"])
    except OSError, ValueError, KeyError, TypeError:
        return False
    return 0 <= time.time() - checked < RECHECK_SECONDS


def note_hooks(store: Store, run_id: int, agent_id: str, off: bool) -> None:
    """Keep the record of the canary's outcome; the info event only when it changes.
    Advisory only: a record that cannot be written or removed never fails the turn."""
    path = hooks_record(agent_id)
    was_off = path.exists()
    with contextlib.suppress(OSError):
        if off:
            path.parent.mkdir(exist_ok=True)
            path.write_text(json.dumps({"checked": time.time()}), encoding="utf-8")
        else:
            path.unlink(missing_ok=True)
    if off != was_off:
        store.add_event(run_id, agent_id, "info", MEMORY_OFF if off else MEMORY_ON)


class TurnRefused(RuntimeError):
    """The turn cannot run; its text is the run's error as it is."""


class CliNotFound(TurnRefused):
    """The provider's CLI is not there."""


def _child_env(
    invocation: Invocation, agent: Agent, token: str, ports: Mapping[str, str] | None = None
) -> dict[str, str]:
    """The environment of the turn's CLI; `ports`: its chat's (chat_ports.environment)."""
    env = {k: v for k, v in os.environ.items() if k not in invocation.unset_env}
    env.update(invocation.env)
    # The desktop's secret signs for agents (preview.py); what an agent runs never sees it.
    env.pop(preview.SECRET_ENV, None)
    env.pop(owner.ENV, None)  # the owner's (owner.py), in case a process kept it
    # Who runs the commands of this turn, for the command (grants: what it may give); a
    # sub-agent's runner inherits its lead's id from the lead's MCP server.
    env["ORCH_AGENT_ID"] = agent.id
    env.update(ports or {})
    # A runner started by a service or launcher may have a thin PATH: the usual install
    # directories after it, where the CLI (and the `node` of its `#!/usr/bin/env node`) is.
    env["PATH"] = locate.search_path(env.get("PATH"))
    env[TURN_ENV] = token
    env[config.TURN_HOME_ENV] = config.turn_home()
    return env


def _start(
    invocation: Invocation, agent: Agent, token: str, stderr: Any, ports: Mapping[str, str]
) -> subprocess.Popen[str]:
    cwd = agent.cwd
    env = _child_env(invocation, agent, token, ports)
    if invocation.canary is not None:
        invocation.canary.unlink(missing_ok=True)
    # In the runner's process group (the runner leads its own session and group, see
    # Orchestrator._launch), so a stop that kills the group ends the CLI as well.
    try:
        return subprocess.Popen(
            invocation.argv,
            cwd=cwd,
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=stderr,
            text=True,
        )
    except FileNotFoundError as exc:
        if exc.filename != invocation.argv[0]:  # e.g. the working directory
            raise
        raise CliNotFound(
            f"the `{invocation.argv[0]}` CLI was not found, so the turn could not start: "
            f"{locate.not_found(invocation.argv[0])}; {locate.says_more()}"
        ) from None


def canary_seconds() -> float:
    return float(os.environ.get(CANARY_ENV) or CANARY_SECONDS)


def wait_for_canary(
    child: subprocess.Popen[str], canary: Path, timeout: float | None = None
) -> str:
    """HOOKS_RAN once the CLI has created `canary` (its SessionStart hook) before it was sent
    anything; HOOKS_OFF when it is still waiting for input after the time: its hooks, the
    guard among them, do not run in this session; EXITED when it ended first (a failure of
    its own: login, flags, a missing session), which says nothing about hooks."""
    if timeout is None:
        timeout = canary_seconds()
    deadline = time.monotonic() + timeout
    while not canary.exists():
        if child.poll() is not None:
            return HOOKS_RAN if canary.exists() else EXITED
        if time.monotonic() >= deadline:
            return HOOKS_RAN if canary.exists() else HOOKS_OFF
        time.sleep(0.05)
    return HOOKS_RAN


LEAD_EXIT_GRACE_SECONDS = 5.0  # a lead's CLI may exit on its own after its answer
TERM_GRACE_SECONDS = 3.0  # between SIGTERM and SIGKILL; well below launcher.STOP_GRACE_SECONDS
QUIET_AFTER_EXIT_SECONDS = 3.0  # the CLI exited but something it started holds its stdout
TURN_ENV = "ORCH_TURN"  # marks the processes of one turn through their environment
RUNNER_ARGV = "-m agentd.runner"  # other runners: sub-agents a lead started


def _pump(stream: Any, lines: queue.Queue[str | None]) -> None:
    """Move the CLI's output lines to a queue (None at the end), so that reading can
    give up on a pipe that a leftover process keeps open."""
    try:
        for line in stream:
            lines.put(line)
    except OSError, ValueError:
        pass
    finally:
        lines.put(None)


def finish_lead_turn(
    child: subprocess.Popen[str], mark: str, known: dict[int, tuple[int, int]], stopped: list[int]
) -> int:
    """After a lead's answer: give the CLI a moment to exit, then end it and everything
    else of the turn. Returns its exit code, or 0 when it had to be ended: the turn is
    complete. A stop (noted in `stopped`, see _stop_noted) before or meanwhile only ends
    it sooner, and is cleared: ending the turn is the stop."""
    deadline = time.monotonic() + LEAD_EXIT_GRACE_SECONDS
    while not stopped and child.poll() is None and time.monotonic() < deadline:
        time.sleep(0.05)
    code = child.poll()  # None: still running; < 0: ended by a signal
    end_turn(child, mark, known)
    stopped.clear()
    return code if code is not None and code > 0 else 0


@dataclasses.dataclass(frozen=True)
class _Proc:
    ppid: int
    pgid: int
    sid: int
    command: str  # on macOS followed by the environment, where ps may show it


def _process_table() -> dict[int, _Proc]:
    """Every process; empty when ps is unavailable."""
    darwin = sys.platform == "darwin"
    argv = ["ps", "-A", "-ww", *(["-E"] if darwin else []), "-o", "pid=,ppid=,pgid=,command="]
    try:
        out = subprocess.run(
            argv, capture_output=True, text=True, errors="replace", timeout=10
        ).stdout
    except OSError, subprocess.SubprocessError:
        return {}
    table = {}
    for line in out.splitlines():
        fields = line.split(None, 3)
        if len(fields) < 3 or not all(field.isdigit() for field in fields[:3]):
            continue
        try:
            sid = os.getsid(int(fields[0]))
        except OSError:
            continue
        command = fields[3] if len(fields) > 3 else ""
        table[int(fields[0])] = _Proc(int(fields[1]), int(fields[2]), sid, command)
    return table


def _marked(pid: int, proc: _Proc, mark: str) -> bool:
    """Whether the process inherited the turn's mark. macOS shows the environment in ps
    (not for system binaries such as /bin/sleep), Linux in /proc."""
    if mark in proc.command:
        return True
    if sys.platform == "darwin":
        return False
    try:
        return mark.encode() in Path(f"/proc/{pid}/environ").read_bytes()
    except OSError:
        return False


def _live_pid(child: subprocess.Popen[str]) -> int | None:
    """The CLI's pid while it is not reaped: afterwards another process may hold it."""
    return child.pid if child.poll() is None else None


def turn_processes(
    cli: int | None, mark: str, known: dict[int, tuple[int, int]] | None = None
) -> dict[int, tuple[int, int]]:
    """The processes of a turn, pid -> (process group, session): the CLI (`cli`, None
    once it has exited) and its descendants; the other members of the runner's session when it leads one (as the
    service launches it); processes that inherited the turn's mark; `known` ones that are
    still the same processes; and the members of process groups and sessions that any of
    these created (Claude's shells start sessions of their own, and what they leave
    behind keeps their ids). Other runners (sub-agents a lead started) and everything in
    their sessions are left out, as is the runner's sleep inhibitor (keep_awake.held)."""
    known = known or {}
    table = _process_table()
    me = os.getpid()
    own_ids = {os.getpgid(0), os.getsid(0)}
    leads_session = os.getsid(0) == me
    runners = {pid for pid, proc in table.items() if pid != me and RUNNER_ARGV in proc.command}

    def foreign(pid: int, proc: _Proc) -> bool:
        return (
            pid == me
            or pid in runners
            or proc.sid in runners
            or proc.pgid in runners
            # The runner's sleep inhibitor (and its child): it lasts until the run is stored.
            or pid in keep_awake.held
            or proc.sid in keep_awake.held
        )

    def same(pid: int) -> bool:  # a known pid not reused by another process since
        return pid not in table or (table[pid].pgid, table[pid].sid) == known[pid]

    found = {
        pid
        for pid, proc in table.items()
        if not foreign(pid, proc)
        and (
            pid == cli
            or (leads_session and proc.sid == me)
            or (pid in known and same(pid))
            or _marked(pid, proc, mark)
        )
    }
    known_ids = {pid for pid in known if same(pid)}
    while True:
        creators = (found | known_ids) - own_ids
        more = {
            pid
            for pid, proc in table.items()
            if pid not in found
            and not foreign(pid, proc)
            and (proc.ppid in found or proc.pgid in creators or proc.sid in creators)
        }
        if not more:
            return {pid: (table[pid].pgid, table[pid].sid) for pid in found}
        found |= more


def _still(pid: int, ids: tuple[int, int]) -> bool:
    """Whether the pid still is that process (same group and session)."""
    try:
        return (os.getpgid(pid), os.getsid(pid)) == ids
    except OSError:
        return False


def _send(procs: dict[int, tuple[int, int]], sig: int) -> None:
    for pid, ids in procs.items():
        if _still(pid, ids):
            with contextlib.suppress(ProcessLookupError, PermissionError):
                os.kill(pid, sig)


@contextlib.contextmanager
def _stop_ignored() -> Any:
    """Ignore SIGTERM/SIGINT (a stop) while the turn is being ended: that is the stop."""
    if threading.current_thread() is not threading.main_thread():
        yield
        return
    previous = {sig: signal.signal(sig, signal.SIG_IGN) for sig in (signal.SIGTERM, signal.SIGINT)}
    try:
        yield
    finally:
        for sig, handler in previous.items():
            signal.signal(sig, handler)


@contextlib.contextmanager
def _stop_noted() -> Any:
    """Note a stop (SIGTERM/SIGINT) during the block in the list it yields, instead of
    raising Stopped: the caller acts on it. A handler, not a signal mask: the reader
    thread would take a masked signal."""
    noted: list[int] = []
    if threading.current_thread() is not threading.main_thread():
        yield noted
        return
    previous = {
        sig: signal.signal(sig, lambda signum, frame: noted.append(signum))
        for sig in (signal.SIGTERM, signal.SIGINT)
    }
    try:
        yield noted
    finally:
        for sig, handler in previous.items():
            signal.signal(sig, handler)


def end_turn(
    child: subprocess.Popen[str], mark: str, known: dict[int, tuple[int, int]] | None = None
) -> None:
    """End the CLI and every other process of the turn (see turn_processes): SIGTERM,
    then, after at most TERM_GRACE_SECONDS, SIGKILL to what a fresh look still finds.
    Signals go to processes only, never to the runner's own group."""
    known = dict(known or {})
    with _stop_ignored():
        child.poll()
        procs = turn_processes(_live_pid(child), mark, known)
        _send(procs, signal.SIGTERM)
        deadline = time.monotonic() + TERM_GRACE_SECONDS
        while time.monotonic() < deadline:
            child.poll()  # reap the CLI so that it does not count as alive
            if not any(_still(pid, ids) for pid, ids in procs.items()):
                break
            time.sleep(0.1)
        child.poll()
        _send(turn_processes(_live_pid(child), mark, {**known, **procs}), signal.SIGKILL)
        with contextlib.suppress(subprocess.TimeoutExpired):
            child.wait(timeout=TERM_GRACE_SECONDS)


def combine_results(results: list[Event]) -> Event | None:
    """One result for a run whose CLI reported several (it answered again after a
    background command ended): text, status and structured output of the last; usage
    summed when the provider reports it per result, the last when it reports session
    totals."""
    if not results:
        return None
    last = results[-1]
    if len(results) == 1:
        return last
    if last.usage is not None and last.usage.cumulative:
        return last
    reported = [
        r.usage or Usage(cost_usd=r.cost_usd)
        for r in results
        if r.usage is not None or r.cost_usd is not None
    ]
    if not reported:
        return last
    usage = sum(reported[1:], reported[0])
    return dataclasses.replace(last, usage=usage, cost_usd=usage.cost_usd)


def measured_context(
    context: Usage | None,
    compaction: Usage | None,
    windows: dict[str, int],
    first: Usage | None = None,
) -> Usage:
    """The context fields of a run's usage from what its stream reported (`first`: its
    first model request)."""
    measured = Usage()
    if first is not None:
        measured.first_context_tokens = first.context_tokens
    if compaction is not None:
        for key in ("compact_trigger", "compact_pre_tokens", "compact_post_tokens"):
            setattr(measured, key, getattr(compaction, key))
    if context is not None:
        measured.context_tokens = context.context_tokens
        window = windows.get(context.model or "")
        if window is None and len(set(windows.values())) == 1:
            window = next(iter(windows.values()))
        measured.context_window = window
    return measured


NOT_COMPACTED = "nothing was compacted"
SIZE_UNKNOWN = (
    "not compacted: the conversation's size is not known (e.g. right after a compaction);"
    " it is after the agent's next turn"
)


def compact_limit(before: Usage | None) -> int | None:
    """A compaction turn's token limit for a CLI that compacts above it: half the size."""
    if before is None or not before.context_tokens:
        return None
    return max(1, before.context_tokens // 2)


def compact_summary(usage: Usage) -> str:
    """The stored result of a compaction run, e.g. `compacted 48k -> 1k tokens`."""
    return f"compacted {kilo(usage.compact_pre_tokens)} -> {kilo(usage.compact_post_tokens)} tokens"


def compaction_note(usage: Usage) -> str:
    """The info event of a compaction the provider reported outside its stream."""
    sizes = f"{usage.compact_pre_tokens or '?'} -> {usage.compact_post_tokens or '?'} tokens"
    return f"context compacted ({usage.compact_trigger}): {sizes}"


def write_result(store: Store, run: Run, scratch: Path, text: str, structured: Any) -> None:
    """Write the full final answer to result.md (a failed run: its last text, else the
    error) and structured output to result.json, each atomically.

    Called before the run is marked finished, so whoever sees it finished (a dependent
    run, get_agent) finds the file. A side channel: a failed write only adds an event and
    the run's outcome is stored as usual.
    """
    files = [("result.md", text)]
    if structured is not None:
        files.append(("result.json", json.dumps(structured, ensure_ascii=False, indent=2)))
    try:
        for name, content in files:
            partial = scratch / f".{name}.tmp"
            partial.write_text(content, encoding="utf-8")
            os.replace(partial, scratch / name)
    except OSError as exc:
        store.add_event(run.id, run.agent_id, "error", f"could not write the result file: {exc}")


def record_usage(
    store: Store,
    run: Run,
    agent: Agent,
    result: Event | None,
    model: str | None,
    session_id: str | None = None,
    measured: Usage | None = None,
) -> Usage | None:
    """Store the run's own tokens and cost; providers may report session totals instead.
    The context fields come from `measured` (see measured_context), also without a result."""
    usage = result.usage if result else None
    if usage is None and result and result.cost_usd is not None:
        usage = Usage(cost_usd=result.cost_usd)
    has_context = measured is not None and any(getattr(measured, k) for k in CONTEXT_FIELDS)
    if usage is None and not has_context:
        return None
    if usage is None:
        usage = Usage()
    elif usage.cumulative:
        # The CLI reported totals for the whole session/thread (Codex always; Claude without
        # model_usage_since_last_result): this run's share is what exceeds the running total
        # of the agent's earlier runs in the same session. Runs recorded under another
        # session id are left out (the session was started over); runs without a recorded
        # session id (old code, or none reported) count. Agent totals stay correct, but
        # per-run values are off in two known cases: the first run under this code of an
        # agent whose earlier runs had no usage records (old code) gets their tokens too
        # (Claude's legacy session cost is known and subtracted, tokens are not), and the
        # tokens of a turn that failed or was stopped without a result land in the agent's
        # next run.
        usage = usage.since(AgentRuns.read(store, agent.id).total_before(run.id, session_id))
    usage.model = model or usage.model
    usage.session_id = session_id
    for key in CONTEXT_FIELDS:
        setattr(usage, key, getattr(measured, key) if measured else None)
    store.set_usage(run.id, agent.id, usage)
    return usage


def main(run_id: int) -> None:
    store = Store()
    launch = lifecycle.attach(store)
    run = store.get_run(run_id)
    if run is None or not run.status.active:
        return
    kind = store.meta(run_id).kind
    store.update_run(run_id, pid=os.getpid())
    store.mark_settling(run_id, True)  # until run_ended, below, has decided what follows
    signal.signal(signal.SIGTERM, _raise_stopped)
    signal.signal(signal.SIGINT, _raise_stopped)
    try:
        take_turn(store, run, kind)
    finally:
        # Whatever happened, the run is over: maybe a parent is now due a notification.
        signal.setitimer(signal.ITIMER_REAL, 0)  # a step's time cap (step_timer)
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        signal.signal(signal.SIGINT, signal.SIG_IGN)
        lifecycle.run_ended(store, run_id, run.agent_id, launch, compacted=kind == COMPACT)


def take_turn(store: Store, run: Run, kind: str) -> None:
    """Wait for the run's turn and execute it; record how it ended. From the turn taken
    until the run is stored, the machine is kept from sleeping on idle (keep_awake)."""
    run_id = run.id
    inhibitor = None
    try:
        # A stop marks its runs before it signals them (launcher.stop_runs). A SIGTERM that
        # came before main's handler was not fatal if this runner inherited it ignored (a
        # runner ending its turn launches with SIGTERM ignored): the mark still stops it.
        if store.meta(run_id).stopping:
            raise Stopped
        if kind == NOTIFICATION:
            prepared = notify.start(store, run)
            if prepared is None:
                return  # nothing to report: the run was deleted without a turn
            run = prepared
        else:
            skip_reason = wait_for_turn(store, run)
            if skip_reason:
                store.add_event(run_id, run.agent_id, "error", f"skipped: {skip_reason}")
                store.finish_run(run_id, RunStatus.SKIPPED, error=skip_reason)
                return
            # The text as it is now that the turn is taken: it may have been replaced
            # while queued (Store.replace_queued), never after.
            run = store.get_run(run_id) or run
        agent = store.get_agent(run.agent_id)
        project = store.get_project(agent.project) if agent and agent.project else None
        if agent is None or (agent.project and project is None):
            raise RuntimeError("agent or project was removed")
        store.add_event(
            run_id, agent.id, "notification" if kind == NOTIFICATION else "prompt", run.prompt
        )
        record.message(store, run)
        refused = budget_refusal(store, agent) if kind == MESSAGE else None
        refused = refused or step_timer(store, agent, kind)
        if refused:
            store.add_event(run_id, agent.id, "error", refused)
            store.finish_run(run_id, RunStatus.FAILED, error=refused)
            return
        inhibitor = hold_awake(store, run_id, agent.id)
        execute(store, run, agent, project)
    except notify.Gone:
        return
    except Stopped:
        withdraw_auto_queued(store)
        if not _drop_unstarted(store, run_id, kind):
            why = f"stopped: {capped[0]}" if capped else "stopped"
            store.add_event(run_id, run.agent_id, "error", why)
            store.finish_run(run_id, RunStatus.STOPPED, error=why)
    except Exception as exc:  # the run must never stay 'running' after its runner is gone
        if not _drop_unstarted(store, run_id, kind):
            message = str(exc) if isinstance(exc, TurnRefused) else f"{type(exc).__name__}: {exc}"
            store.add_event(run_id, run.agent_id, "error", message)
            store.finish_run(run_id, RunStatus.FAILED, error=message)
    finally:
        keep_awake.release(inhibitor, store, run_id, run.agent_id)


auto_queued: list[int] = []  # the automatic compaction this runner's turn queued


def queue_auto_compaction(store: Store, run_id: int) -> None:
    """lifecycle.turn_done (the automatic compaction check), which must never fail the turn
    whose end calls it; only a stop goes through (take_turn then withdraws what was queued)."""
    try:
        queued = lifecycle.turn_done(store, run_id, lifecycle.launch_for(store))
    except Stopped:
        raise
    except Exception as exc:
        print(f"queueing an automatic compaction failed: {exc!r}", file=sys.stderr)
    else:
        if queued is not None:
            auto_queued.append(queued.id)


def withdraw_auto_queued(store: Store) -> None:
    """A stopped turn leaves no automatic compaction queued behind it."""
    for run_id in auto_queued:
        with contextlib.suppress(ValueError):  # it started (the stop reaches it) or is gone
            store.withdraw_queued(run_id)
    auto_queued.clear()


def check_budgets(store: Store, agent_id: str) -> None:
    """costs.usage_recorded (the budget warnings), which must never fail the turn whose cost
    it counts; only a stop goes through."""
    try:
        costs.usage_recorded(store, agent_id)
    except Stopped:
        raise
    except Exception as exc:
        print(f"checking the budgets failed: {exc!r}", file=sys.stderr)


def budget_refusal(store: Store, agent: Agent) -> str | None:
    """costs.refusal for a message turn that has just taken its agent's turn: why a budget's
    opt-in hard stop refuses it, or None. Notification and compaction turns are never
    refused (they report or tidy up work already paid for; refusing a notification would
    leave its parent waiting). A check that fails lets the turn run; only a stop goes
    through."""
    try:
        return costs.refusal(store, agent.project)
    except Stopped:
        raise
    except Exception as exc:
        print(f"checking the budgets' hard stop failed: {exc!r}", file=sys.stderr)
        return None


capped: list[str] = []  # the time cap of a step that stopped this runner's turn


def step_timer(store: Store, agent: Agent, kind: str) -> str | None:
    """For a turn in a chat's step with a time cap (steps.deadline), not a compaction: stop
    the turn when the step's time is up, as a stop does (a SIGTERM to this runner, so the windows that hold a
    stop off hold this one off too). Why a message turn is refused when the time is up
    already; None otherwise. A check that fails lets the turn run; only a stop goes
    through."""
    try:
        found = steps.deadline(store, agent)
    except Stopped:
        raise
    except Exception as exc:
        print(f"checking the step's time cap failed: {exc!r}", file=sys.stderr)
        return None
    if found is None:
        return None
    seconds, why = found
    if seconds <= 0:
        return why if kind == MESSAGE else None
    if kind == COMPACT:  # tidying up a session is no part of the step's work
        return None

    def time_up(signum: int, frame: object) -> None:
        capped.append(why)
        os.kill(os.getpid(), signal.SIGTERM)

    signal.signal(signal.SIGALRM, time_up)
    signal.setitimer(signal.ITIMER_REAL, seconds)
    return None


def hold_awake(store: Store, run_id: int, agent_id: str) -> Any:
    """keep_awake.start, which must never fail a turn (a busy database, an odd setting);
    only a stop goes through."""
    try:
        return keep_awake.start(store, run_id, agent_id, unset=TURN_ENV)
    except Stopped:
        raise
    except Exception:
        return None


def _drop_unstarted(store: Store, run_id: int, kind: str) -> bool:
    """Delete a notification run that never had a turn (it must not stay as a failed or
    stopped last run, nor be reported upward). True when it was one."""
    fresh = store.get_run(run_id)
    if kind == NOTIFICATION and fresh and fresh.started_at is None:
        store.delete_run(run_id)
        return True
    return False


if __name__ == "__main__":
    # A runner launched while another one ends its turn (a parent's notification run, from
    # core/lifecycle.run_ended) would inherit its ignored SIGTERM and SIGINT until main
    # sets its own handlers: the defaults, as for any other start.
    signal.signal(signal.SIGTERM, signal.SIG_DFL)
    signal.signal(signal.SIGINT, signal.default_int_handler)
    main(int(sys.argv[1]))
