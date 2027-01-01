"""Dispatching work: creating agents (the project lead, the orchestrator), queueing their
turns with dependencies, and withdrawing or editing a queued message."""

from __future__ import annotations

import contextlib
import json
import re
import sqlite3
import uuid
from dataclasses import replace
from pathlib import Path
from typing import Any, Protocol

from .. import (
    agent_names,
    automation,
    branch_flow,
    branch_names,
    config,
    git,
    ownership_guard,
    plans,
    providers,
    repo_trees,
    roles,
    settings,
    skill_routing,
    step_team,
    task_workflow,
    workflow_picks,
    workflows,
)
from .. import skills as skill_registry
from ..errors import OrchestratorError
from ..models import COMPACT, MESSAGE, NOTIFICATION, NOTIFY_MODES, Agent, Project, Run, RunStatus
from ..redact import redact
from ..store import ANYONE, Store
from ..timeline import AgentRuns
from . import availability, chat_titles, grants, made_agents, steps


class Facade(Protocol):
    """What these functions use of the facade (they are its methods)."""

    store: Store

    def project(self, name: str) -> Project: ...

    def agent(self, agent_id: str) -> Agent: ...

    def create_agent(
        self,
        project_name: str,
        *,
        name: str | None = None,
        role: str = "worker",
        provider: str | None = None,
        model: str | None = None,
        effort: str | None = None,
        worktree: bool | None = None,
        share_with: str | None = None,
        base: str | None = None,
        repo: str | None = None,
        parent_id: str | None = None,
        permission: str | None = None,
        capabilities: dict[str, bool] | None = None,
        granter: Agent | None = None,
        owned_paths: list[str] | None = None,
        skills: list[str] | None = None,
        skill_tags: list[str] | None = None,
        plan: bool = False,
        workflow: str | None = None,
        title: str | None = None,
        instructions: str | None = None,
        purpose: str | None = None,
    ) -> Agent: ...

    def send(
        self,
        agent_id: str,
        message: str,
        after: list[str | int] | None = None,
        output_schema: dict[str, Any] | None = None,
        role_schema: bool = False,
        sender: str | None = None,
        notify: str = "each",
        capabilities: dict[str, bool | None] | None = None,
        granter: Agent | None = None,
        typed: bool = False,
    ) -> Run: ...

    def _cause(self, sender: str | None) -> int | None: ...

    @staticmethod
    def _check_notify(notify: str) -> None: ...

    @staticmethod
    def role_schema(
        role: str, project_path: str | None, task_roles: Path | None = None
    ) -> dict[str, Any] | None: ...

    @staticmethod
    def _orchestrator_draft(provider: str | None = None, wait: bool = True) -> Agent: ...

    def _resolve_after(self, after: list[str | int] | None) -> list[int]: ...

    def run_ended(self, run_id: int, agent_id: str, recheck: bool = False) -> None: ...

    def _launch(self, run: Run) -> None: ...


LEAD_ROLE = "lead"
ORCHESTRATOR_ID = "orchestrator"
ID_DRAWS = 64  # tries at a free `<name>-<4 hex>` agent id
WITHDRAWN_PREVIEW_CHARS = 80  # of a withdrawn message, in the agent's info event

# A provider fallback at an agent's creation, noted on its first run (an info event) by
# `send`, which follows the creation in the same process. Per process, not stored.
_first_run_notes: dict[str, str] = {}


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:32].strip("-") or "agent"


def create_agent(
    orch: Facade,
    project_name: str,
    *,
    name: str | None = None,
    role: str = "worker",
    provider: str | None = None,
    model: str | None = None,
    effort: str | None = None,
    worktree: bool | None = None,
    share_with: str | None = None,
    base: str | None = None,
    repo: str | None = None,
    parent_id: str | None = None,
    permission: str | None = None,
    capabilities: dict[str, bool] | None = None,
    granter: Agent | None = None,
    owned_paths: list[str] | None = None,
    skills: list[str] | None = None,
    skill_tags: list[str] | None = None,
    plan: bool = False,
    workflow: str | None = None,
    title: str | None = None,
    instructions: str | None = None,
    purpose: str | None = None,
) -> Agent:
    """Register an agent. Its worktree is created lazily, when its first run starts.

    `capabilities`: the agent's own setting ({name: bool}), given by `granter` (the agent
    that starts it; None: the owner), checked as grants.granted does; one its provider does
    not support is kept, and `provider_note` says so.
    `owned_paths`: the only paths, relative to its working directory, that the agent's
    file-writing tools may change (ownership_guard.py); None: the role's `owns`, or no
    restriction. With a role that owns paths it may only narrow them, as it may a parent's
    (the parent's when neither names any). Refused on a provider that cannot enforce them.
    `skills`, `skill_tags`: the skills the lead chose for the agent, by name and by tag. An
    agent with owned paths or either of them gets only the skills of its slice
    (skill_routing.py); any other agent gets every skill.
    `plan`: its turns run in plan mode until its plan is approved (plans.py). Refused on a
    provider that cannot hold a plan for review.
    `workflow`: a lead's, by name (workflows.py); a lead without one takes the workflow of
    the task it is started in, else the repo's default (`.agents/config.yaml`), else the
    built-in `default`. The name is recorded at creation, so a later change to the repo's
    default leaves the task as it is. A workflow with `gates.plan`
    starts its lead in plan mode, on a provider that can hold a plan for review. Its role
    comes from the task's roles, generated from the workflow (task_workflow.py), when it has
    them.
    `title`: a chat's, on its lead (core/chats.py).
    `repo`: in a folder of several repositories, the one that `base`, a branch or a commit of it,
    is in: the agent's branch there starts from it, and in the others from what is checked out.
    `instructions`: written by the parent, the lead of a workflow's step that may make agents of
    its own (step_team.py), in place of a saved role (core/made_agents.py).
    `purpose`: what the agent is for, in one line. With one, a `name` that says nothing of the job
    (none, a role's, a code) is made from it (agent_names.py)."""
    project = orch.project(project_name)
    if purpose := agent_names.purpose_line(redact(purpose or "")):
        known = {each.name for each in roles.available(project.path)}
        name = agent_names.called(name, role, purpose, known)
    parent = orch.agent(parent_id) if parent_id else None
    begin = _beginning(project, repo, base) if repo else None
    if begin:
        base, worktree = None, True
    task_roles = task_workflow.roles_dir(orch.store, parent) if parent else None
    if parent and workflow_picks.picking(orch.store, parent.id):
        raise OrchestratorError(
            "pick the chat's workflow first (pick_workflow): its steps start the team"
        )
    if parent:
        try:
            task_workflow.check_team(
                orch.store, parent, role, model, project.path, made=instructions is not None
            )
        except (ValueError, workflows.WorkflowError) as exc:
            raise OrchestratorError(str(exc)) from None
    elif instructions is not None:
        raise OrchestratorError("only the lead of a workflow's step makes agents of its own")
    if role.startswith(roles.MADE):
        raise OrchestratorError(f"the role '{role}' is one agent's own: no other can have it")
    try:
        if parent and instructions is not None:
            role_def = made_agents.role_for(
                orch.store, parent, project, role, provider, instructions
            )
            provider = parent.provider
            permission = parent.permission
        else:
            role_def = roles.load(role, project.path, task_roles)
    except (KeyError, roles.RoleFileError) as exc:
        raise OrchestratorError(str(exc.args[0])) from None
    if workflow and not role_def.lead:
        raise OrchestratorError(f"only a lead runs a workflow, and '{role}' is not a lead role")
    if parent and role_def.lead and (sub := step_team.current(orch.store, parent.id)):
        raise OrchestratorError(
            f"the step '{sub.step}' starts no lead: '{role}' would start agents of its own"
        )
    gates = task_workflow.Gates()
    chosen: workflows.Workflow | None = None
    needs_none = False
    if role_def.lead:
        # A new chat (only they have a title: chats.start_chat) that is known to need no workflow is
        # on Auto, whatever the repo's config names.
        needs_none = workflow == workflow_picks.NONE and parent is None and title is not None
        asked = workflow = None if needs_none else workflow
        workflow = workflow or (task_workflow.workflow_name(orch.store, parent) if parent else None)
        inherited = workflow is not None and not asked  # from the task of the lead's parent
        repo_name = None
        if not workflow and not needs_none:
            try:
                repo_name = workflow = workflows.repo_default(project.path)
            except workflows.WorkflowError as exc:
                raise OrchestratorError(str(exc)) from None
        named = workflow is not None  # else the built-in default, recorded as none
        # A new chat on Auto picks its workflow on its lead's first turn (core/auto_pick.py):
        # until then it has none, and no plan gate. The same as workflow_picks.on_auto of the
        # agent this creates, whose pick is opened below.
        on_auto = not named and parent is None and title is not None
        try:
            if not on_auto:
                chosen = _lead_workflow(
                    workflow or task_workflow.DEFAULT, project, parent, title, inherited, named
                )
            if not on_auto and chosen is None:  # steps and no team view, or a chat's, not asked
                if asked:
                    raise workflows.WorkflowError(
                        f"the workflow '{asked}' has steps, which only a new chat runs, and no"
                        " lead role to run as one team"
                    )
                workflow = task_workflow.DEFAULT
                chosen = task_workflow.find(workflow, project.path)
            if chosen is not None:
                gates = task_workflow.in_effect(orch.store, task_workflow.Gates.of(chosen.gates))
        except workflows.WorkflowError as exc:
            if repo_name:
                where = workflows.repo_config_path(project.path)
                raise OrchestratorError(
                    f"{exc} (the repo's default workflow, in {where})"
                ) from None
            if workflow:
                raise OrchestratorError(str(exc)) from None
            # The built-in default replaced by a broken file: the lead's first turn says why.
    if not skills and not skill_tags:
        skills = role_def.skills or None
    choice = availability.choose(
        provider,
        [
            (role_def.provider, f"the {role} role's provider"),
            (project.default_provider, "the project's default"),
        ],
    )
    provider_name = choice.provider
    note = choice.note
    # A workflow with a Fable role, without the owner's consent or access: the lead runs default.
    if (
        chosen is not None
        and provider_name == settings.WORKFLOW_PROVIDER
        and (refused := fable_refusal(orch.store, chosen))
    ):
        workflow = task_workflow.DEFAULT
        try:
            fallback = task_workflow.find(workflow, project.path)
        except workflows.WorkflowError as exc:
            raise OrchestratorError(f"{refused}; and {exc}") from None
        if fable_refusal(orch.store, fallback):
            raise OrchestratorError(f"{refused}; and '{workflow}' runs Fable too")
        gates = task_workflow.in_effect(orch.store, task_workflow.Gates.of(fallback.gates))
        note = "; ".join(filter(None, (note, f"{refused}: this lead runs '{workflow}'")))
    if model:
        try:
            settings.check_model(model)
        except ValueError as exc:
            raise OrchestratorError(str(exc)) from None
    if effort and effort not in providers.get(provider_name).efforts:
        raise OrchestratorError(providers.no_effort(provider_name, effort))
    owned = _owned(owned_paths, role_def, provider_name, parent)
    routing = _routing(project.path, owned, skills, skill_tags)
    # The workflow's plan gate: the lead plans first, for the owner's approval, on a provider
    # that can hold a plan for review (on another one it starts without the gate).
    if role_def.lead and gates.plan and not plan:
        plan = plans.holds(provider_name)
    if plan:
        check_reviews_plans(provider_name)
    draft = Agent(id="", project=project.name, name="", role=role, provider=provider_name, cwd="")
    own = grants.granted(orch, draft, capabilities or {}, granter)
    if parent and instructions is not None:
        own = {**made_agents.lacking(orch.store, parent), **own}

    # A shared task's worktree, for a sub-agent its role would give a new one and the lead
    # gave no worktree, share or base of its own.
    if parent and role_def.worktree and worktree is None and not share_with and not base:
        host = task_workflow.worker_host(orch.store, parent, project.path)
        share_with = host.id if host else None
    # Without Git, a sub-agent never works in the folder itself while its task has a copy: the
    # lead's, or in a parallel step the step's (task_workflow.team_head).
    lead = task_workflow.team_head(orch.store, parent) if parent and not project.git else None
    alone = role_def.worktree if worktree is None else worktree
    if lead and lead.owns_copy and not (share_with or base or alone):
        share_with = lead.id
    own_tree = not share_with and (role_def.worktree if worktree is None else worktree)
    base_ref = None
    if own_tree:
        base_agent = orch.store.get_agent(base) if base else None
        if project.git:
            task = task_workflow.lead_of(orch.store, parent) if parent and not base else None
            # A chat's lead has no tree: the branch it was started from is its task's base.
            task_base = task.base_ref if task and not task.branch else None
            if parent and not base:
                task_base = task_workflow.worker_base(orch.store, parent, project.path) or task_base
            base_ref = (base_agent.branch if base_agent else base) or task_base
            base_ref = base_ref or _start(orch, project)
        elif base and not (
            base_agent and base_agent.owns_copy and base_agent.project == project.name
        ):
            raise OrchestratorError(
                f"{project.name} is not a Git repository, so it has no branch '{base}': name an agent of it that has a"
                " copy of its own"
            )
        else:  # the copy it starts from; none: the folder
            base_ref = (base_agent or lead).id if base_agent or lead else None
    elif base and project.git and role_def.lead and not share_with:
        base_ref = base  # the branch its task's worktrees start from (above)
    elif project.git and role_def.lead and not share_with and not parent:
        # So that its work goes there too, when that is not where the project was added.
        begins = _start(orch, project)
        base_ref = begins if begins != project.base_branch else None
    # Another process may be naming an agent of the same chat.
    with branch_names.lock() if own_tree else contextlib.nullcontext():
        prefix = branch_names.prefix_of(orch.store, project)
        for _ in range(ID_DRAWS):  # four hex digits per name: a drawn id may be taken
            agent_id = f"{slug(name or role)}-{uuid.uuid4().hex[:4]}"
            if orch.store.get_agent(agent_id):  # archived agents keep their ids too
                continue
            if share_with:
                cwd = orch.agent(share_with).cwd
            elif own_tree:
                tree = branch_names.for_new(
                    orch.store, project, parent, agent_id, name or role, title
                )
                cwd = str(config.worktrees_dir(project.name) / tree)
            else:
                cwd = project.path
            try:
                new = Agent(
                    id=agent_id,
                    project=project.name,
                    name=name or role,
                    role=role,
                    provider=provider_name,
                    cwd=cwd,
                    parent_id=parent_id,
                    model=model or None,
                    effort=effort,
                    branch=(prefix + tree if project.git else "") if own_tree else None,
                    base_ref=base_ref,
                    permission=permission,
                    capabilities=json.dumps(own) if own else None,
                    owned_paths=json.dumps(owned) if owned is not None else None,
                    skills=json.dumps(routing.chosen) if routing is not None else None,
                    plan_state=plans.PLANNING if plan else None,
                    workflow=workflow if role_def.lead else None,
                    title=title,
                    purpose=purpose,
                )
                if parent and instructions is not None:
                    agent = made_agents.add(orch.store, parent, new, role_def)
                elif parent:  # checked again where nothing can come between it and the new agent
                    with orch.store.transaction() as conn:
                        task_workflow.check_room(orch.store, parent)
                        agent = orch.store.insert_agent(conn, new)
                else:
                    agent = orch.store.add_agent(new)
            except ValueError as exc:
                raise OrchestratorError(str(exc)) from None
            except sqlite3.IntegrityError as exc:
                if "agents.id" not in str(exc):
                    raise
                continue  # another process took the id since the check
            break
        else:
            raise OrchestratorError(
                f"no free agent id for '{slug(name or role)}': use another name"
            )
    if repo and begin:  # before its first turn, which makes the worktrees
        repo_trees.begin_at(orch.store, agent, repo, *begin)
    if role_def.lead and workflow_picks.on_auto(agent):  # created without a workflow (above)
        workflow_picks.open_pick(orch.store, agent.id)
        if needs_none:  # also when its lead doesn't say so
            workflow_picks.choose(orch.store, agent.id, workflow_picks.NONE, "")
    agent = _noted(agent, note)
    if unsupported := grants.unsupported_note(provider_name, own, orch.store):  # the runner too
        agent.provider_note = "; ".join(filter(None, (agent.provider_note, unsupported)))
    if routing is not None and routing.dropped:
        dropped = f"skills past the limit of {skill_routing.LIMIT}, not routed: " + ", ".join(
            routing.dropped
        )
        agent.provider_note = "; ".join(filter(None, (agent.provider_note, dropped)))
    return agent


def _start(orch: Facade, project: Project) -> str:
    """What a new branch of the project starts from when nobody says: its work branch."""
    return branch_flow.start_ref(orch.store, project, project.path) or project.base_branch


def _beginning(project: Project, repo: str, base: str | None) -> tuple[str, str]:
    """`base` in the repository `repo` of the project's folder, and the commit it is at."""
    path = next((each for each in repo_trees.sources(project) if each.name == repo), None)
    if path is None:
        raise OrchestratorError(f"{project.name} holds no repository '{repo}'")
    try:
        at = git.resolve_commit(path, base or "", git.view_env(path))
    except (git.GitError, OSError) as exc:
        raise OrchestratorError(str(exc)) from None
    # A branch or a full commit, and no other revision: it is also what the work is merged into.
    named = git.is_commit(base or "") or (git.valid_branch(base) and git.branch_exists(path, base))
    if not base or at is None or not named:
        raise OrchestratorError(f"{repo} has no branch '{base or ''}'")
    return base, at


def _routing(
    project_path: str,
    owned: list[str] | None,
    names: list[str] | None,
    tags: list[str] | None,
) -> skill_routing.Routing | None:
    """The skills of the agent's slice; None for an agent without a slice (every skill)."""
    if owned is None and not names and not tags:
        return None
    registry = skill_registry.scan(Path(project_path))
    try:
        return skill_routing.choose(registry, owned or (), tags or (), names or ())
    except ValueError as exc:
        raise OrchestratorError(str(exc)) from None


def _owned(
    paths: list[str] | None, role_def: roles.Role, provider_name: str, parent: Agent | None
) -> list[str] | None:
    """The owned paths to store, checked; None for no restriction. The role's `owns` when
    the spawn names none; named ones must lie inside the role's. Under a parent with owned
    paths (a workflow step's agent: core/steps.py), the parent's when neither names any, and
    they must lie inside the parent's."""
    role_owns = None
    if role_def.owns is not None:
        try:
            role_owns = ownership_guard.check_owned(role_def.owns)
        except ValueError as exc:
            raise OrchestratorError(f"role '{role_def.name}' ({role_def.source}): {exc}") from None
    if paths is None:
        owned = role_owns
    else:
        try:
            owned = ownership_guard.check_owned(paths)
        except ValueError as exc:
            raise OrchestratorError(str(exc)) from None
        if role_owns is not None and (wider := ownership_guard.outside(owned, role_owns)):
            raise OrchestratorError(
                f"owned paths {', '.join(wider)}: the {role_def.name} role owns only "
                f"{', '.join(role_owns)}; a spawn may only narrow them"
            )
    if parent is not None and parent.owned_paths:
        within = json.loads(parent.owned_paths)
        if owned is None:
            owned = within
        elif wider := ownership_guard.outside(owned, within):
            raise OrchestratorError(
                f"owned paths {', '.join(wider)}: {parent.id} owns only {', '.join(within)};"
                " the agents it starts may only narrow them"
            )
    if owned is not None:
        check_enforces(provider_name)
    return owned


def check_enforces(provider_name: str) -> None:
    """Refuse a provider that cannot enforce owned paths, for an agent that has them."""
    if not getattr(providers.get(provider_name), "enforces_ownership", False):
        raise OrchestratorError(
            f"{provider_name} cannot enforce owned paths; use a provider that can (claude)"
        )


def check_reviews_plans(provider_name: str) -> None:
    """Refuse a provider that cannot hold a plan for review, for an agent in plan review."""
    if not plans.holds(provider_name):
        raise OrchestratorError(
            f"{provider_name} cannot hold a plan for review; use a provider that can (claude)"
        )


def fable_refusal(store: Store, workflow: workflows.Workflow) -> str | None:
    """Why a lead on Claude may not run `workflow`, which runs a role (or its advisor) on
    Fable: the owner has not agreed to spend usage credits on it (the setting
    `fable_usage_credits`), or Claude's model list offers no Fable. None: it may, or no role
    runs on Fable. A model list that does not know the account lets it through, and the CLI
    says what is wrong."""
    fable = workflows.RANKS["fable"]
    if not any(
        workflows.rank(value) == fable
        for role in workflow.roles.values()
        for value in (role.get("model"), role.get("advisor"))
        if isinstance(value, str)
    ):
        return None
    if not settings.fable_usage_credits(store):
        return (
            f"the workflow '{workflow.name}' runs Fable, which spends usage credits, and you"
            f" have not agreed to that (`{config.CLI_NAME} config fable-usage-credits on`)"
        )
    if availability.offers(settings.WORKFLOW_PROVIDER, "fable") is False:
        return (
            f"the workflow '{workflow.name}' runs Fable, which your Claude account's model list"
            " does not offer"
        )
    return None


def _noted(agent: Agent, note: str | None) -> Agent:
    """The new agent with its provider note, kept for its first run as well."""
    if note:
        _first_run_notes[agent.id] = note
    agent.provider_note = note
    return agent


def send(
    orch: Facade,
    agent_id: str,
    message: str,
    after: list[str | int] | None = None,
    output_schema: dict[str, Any] | None = None,
    role_schema: bool = False,
    sender: str | None = None,
    notify: str = "each",
    capabilities: dict[str, bool | None] | None = None,
    granter: Agent | None = None,
    typed: bool = False,
) -> Run:
    """Queue a turn for an agent and start its runner. Returns immediately.

    With `role_schema` and no `output_schema` the agent's role default schema applies.
    `sender` is the agent that sends it (None: the user); when that is the agent's
    parent, `notify` says when it is woken: `each` once this agent is done, `all` once
    all its agents are. The sender's running turn is recorded as the run's cause.
    `capabilities`: changes to the agent's own setting ({name: True|False|None}) made by
    `granter` (None: the owner) before the message is queued, so they hold from this turn
    on (grants.set_agent_capabilities); a refused change queues nothing.
    `typed`: the owner typed the message in the app or the dashboard (corrections.py reads only
    those).
    """
    agent = orch.agent(agent_id)
    orch._check_notify(notify)
    by = orch.store.get_agent(sender) if sender else None

    def check() -> None:
        if by is not None:
            try:
                task_workflow.check_message(orch.store, by, agent)
            except ValueError as exc:
                raise OrchestratorError(str(exc)) from None

    check()  # before anything changes, and again as the run is written
    if output_schema is None and role_schema:
        project = orch.store.get_project(agent.project) if agent.project else None
        output_schema = orch.role_schema(
            agent.role,
            project.path if project else None,
            task_workflow.roles_dir(orch.store, agent),
        )
    depends_on = orch._resolve_after(after)
    if capabilities:
        grants.set_agent_capabilities(orch, agent.id, capabilities, granter)
    run = orch.store.add_run(
        agent.id,
        message,
        depends_on,
        output_schema,
        kind=MESSAGE,
        sender=sender,
        notify=notify,
        cause_run=orch._cause(sender),
        typed=typed,
        check=check if by else None,
    )
    if note := _first_run_notes.pop(agent.id, None):
        orch.store.add_event(run.id, agent.id, "info", note)
    orch._launch(run)
    return run


def _cause(orch: Facade, sender: str | None) -> int | None:
    running = orch.store.running_run(sender) if sender else None
    return running.id if running else None


def _check_notify(notify: str) -> None:
    if notify not in NOTIFY_MODES:
        raise OrchestratorError(f"notify must be one of: {', '.join(NOTIFY_MODES)}")


def _lead_workflow(
    name: str,
    project: Project,
    parent: Agent | None,
    title: str | None,
    inherited: bool,
    named: bool,
) -> workflows.Workflow | None:
    """The workflow `name` for a new lead: one with steps for a new chat's lead (a lead with a
    title and no parent) that names it (`named`: chosen or the repo's, not the built-in default
    a chat on Auto falls back to), and only one the step runner can run (steps.check); for any
    other lead its team view (workflows.as_team). None for one with steps that has no team
    view, or that a lead takes from the task it is started in (`inherited`: it runs
    `default`). Raises WorkflowError."""
    found = workflows.find(name, project.path)
    if not found.stepped:
        return found
    if parent is not None or title is None or not named:
        return None if inherited else workflows.as_team(found)
    try:
        steps.check(found, project.path, steps.compares(project))
    except steps.StepError as exc:
        raise workflows.WorkflowError(str(exc)) from None
    return found


def stepped(orch: Facade, agent: Agent) -> workflows.Workflow | None:
    """The workflow with steps a new chat's lead runs, or None."""
    if agent.workflow is None or agent.parent_id or agent.title is None or not agent.project:
        return None
    try:
        found = workflows.find(agent.workflow, orch.project(agent.project).path)
    except workflows.WorkflowError:
        return None
    return found if found.stepped else None


def spawn(orch: Facade, project_name: str, task: str, **options: Any) -> tuple[Agent, Run]:
    after = options.pop("after", None)
    output_schema = options.pop("output_schema", None)
    sender = options.pop("sender", None)
    notify_mode = options.pop("notify", "each")
    trial = options.pop("trial", False)
    profile = options.pop("profile", None)
    orch._check_notify(notify_mode)
    if options.pop("role_schema", False) and output_schema is None:
        # Resolved before the agent exists, so a broken schema leaves no agent behind.
        path = orch.project(project_name).path
        parent = orch.agent(options["parent_id"]) if options.get("parent_id") else None
        task_roles = task_workflow.roles_dir(orch.store, parent) if parent else None
        output_schema = orch.role_schema(options.get("role") or "worker", path, task_roles)
    agent = orch.create_agent(project_name, **options)
    if profile is not None:  # before its first turn, which reads it as it starts
        automation.start(orch.store, agent.project, agent.id, profile)
    step = None
    workflow = stepped(orch, agent)
    if trial and workflow is None:  # its end is what a trial holds back (core/step_end.py)
        orch.store.delete_agent(agent.id)
        raise OrchestratorError(
            f"only a workflow with steps can be tried, and '{agent.workflow or 'Auto'}' has none"
        )
    if workflow is not None:
        # The run is recorded and the lead seated for the first step before the owner's first
        # message is queued: that message starts it (core/steps.py).
        try:
            step = steps.begin(orch.store, agent, workflow, task, trial)
        except steps.StepError as exc:
            orch.store.delete_agent(agent.id)
            raise OrchestratorError(str(exc)) from None
        agent = orch.agent(agent.id)
        if "parallel" in workflow.steps[0]:  # no lead takes the first message: the block does
            run = steps.first_message(orch.store, agent, task, orch._launch)
            chat_titles.request(agent)
            return agent, run
    else:
        task_workflow.start_planning(orch.store, agent)
        agent = replace(agent, plan_state=orch.agent(agent.id).plan_state)
    run = orch.send(agent.id, task, after, output_schema, sender=sender, notify=notify_mode)
    if step is not None:
        steps.started(orch.store, step, run.id)
    chat_titles.request(agent)
    return agent, run


def role_schema(
    role: str, project_path: str | None, task_roles: Path | None = None
) -> dict[str, Any] | None:
    """The role's default output schema for agent-to-agent handoff (None: free text).
    `task_roles`: the roles of the task the agent is in, which come first."""
    try:
        return roles.output_schema(roles.load(role, project_path, task_roles), project_path)
    except (KeyError, roles.RoleFileError) as exc:
        raise OrchestratorError(str(exc.args[0])) from None
    except roles.SchemaError as exc:
        raise OrchestratorError(str(exc)) from None


def lead(
    orch: Facade, project_name: str, adopt: str | None = None, provider: str | None = None
) -> Agent:
    """The project's own agent: works in the main checkout and may run sub-agents.

    `adopt`: the headless orchestrator asking; a lead created before it existed (no
    parent) becomes its child, so that the orchestrator is notified about it. `provider`:
    the lead's provider when it is created now (default: the project's); a lead that
    exists on another one keeps it, and its `provider_note` says so. A chat's lead is
    never the project's (task_workflow.leads_task).
    """
    for agent in orch.store.list_agents(orch.project(project_name).name):
        if (
            agent.role == LEAD_ROLE
            and agent.parent_id in (None, ORCHESTRATOR_ID)
            and not task_workflow.leads_task(agent)
        ):
            if adopt == ORCHESTRATOR_ID and agent.parent_id is None:
                orch.store.set_parent(agent.id, ORCHESTRATOR_ID)
                agent.parent_id = ORCHESTRATOR_ID
            if provider and provider != agent.provider:
                agent.provider_note = (
                    f"the lead already runs on {agent.provider}, not {provider}: an existing"
                    " lead keeps its provider until it is moved"
                )
            return agent
    parent = ORCHESTRATOR_ID if orch.store.get_agent(ORCHESTRATOR_ID) else None
    return orch.create_agent(
        project_name, name="lead", role=LEAD_ROLE, parent_id=parent, provider=provider
    )


def orchestrator(orch: Facade, provider: str | None = None) -> Agent:
    """The headless top-level orchestrator agent (the one the dashboard talks to).

    It belongs to no project, works in the orchestrator workspace and reaches every
    project through the MCP tools. `cuadrilla chat` is a separate, interactive session.
    `provider`: the one it is created on, when it is created now (see _orchestrator_draft).
    """
    existing = orch.store.get_agent(ORCHESTRATOR_ID)
    if existing:
        return existing
    draft = orch._orchestrator_draft(provider)
    agent = orch.store.add_agent(replace(draft, cwd=str(config.workspace_dir())))
    return _noted(agent, draft.provider_note)


def _orchestrator_draft(provider: str | None = None, wait: bool = True) -> Agent:
    """The orchestrator agent as it is created on first use, without creating anything
    (not stored; its workspace is made when it is created). Its provider: `provider`
    (explicit), else the orchestrator role's, else the first usable one. `wait=False`:
    without waiting for an availability check (for a view of it)."""
    role = roles.load(ORCHESTRATOR_ID)
    defaults = [(role.provider, "the orchestrator role's provider")]
    try:
        choice = availability.choose(provider, defaults, wait=wait)
    except availability.NoneUsable as exc:  # its first turn fails with the runner's reason
        choice = availability.Choice(role.provider or next(iter(providers.PROVIDERS)), str(exc))
    except OrchestratorError as exc:  # the role names one not registered in this process
        if provider or not role.provider:
            raise
        choice = availability.Choice(role.provider, str(exc))  # its first turn says so
    return Agent(
        id=ORCHESTRATOR_ID,
        project=None,
        name=ORCHESTRATOR_ID,
        role=ORCHESTRATOR_ID,
        provider=choice.provider,
        cwd="",
        provider_note=choice.note,
    )


def _resolve_after(orch: Facade, after: list[str | int] | None) -> list[int]:
    """Dependencies may name a run id or an agent (meaning its latest run)."""
    run_ids = []
    for ref in after or []:
        if isinstance(ref, int) or str(ref).isdigit():
            if orch.store.get_run(int(ref)) is None:
                raise OrchestratorError(f"unknown run {ref}")
            run_ids.append(int(ref))
        else:
            agent = orch.agent(str(ref))
            timeline = AgentRuns.read(orch.store, agent.id)
            meta = timeline.meta
            # Not a waiting notification: it is deleted when it has nothing to report.
            # Not a compaction either: it is no work of the agent's.
            runs = [
                run
                for run in timeline.answers()
                if not (
                    run.status is RunStatus.WAITING
                    and run.id in meta
                    and meta[run.id].kind == NOTIFICATION
                )
            ]
            if runs:
                run_ids.append(runs[-1].id)
    return run_ids


def withdraw(orch: Facade, run_id: int, sender: Any = ANYONE) -> Run:
    """Withdraw a queued message or compaction that has not started: it never runs and
    leaves no run behind (runs waiting for it are skipped as for any vanished
    dependency); the agent's running turn and its other queued runs go on. `sender`:
    only a run that this agent queued. Returns the run as it was."""
    what = "compaction" if orch.store.meta(run_id).kind == COMPACT else "message"
    try:
        run = orch.store.withdraw_queued(run_id, sender)
    except ValueError as exc:
        raise OrchestratorError(f"cannot withdraw: {exc}") from None
    preview = " ".join(run.prompt.split())[:WITHDRAWN_PREVIEW_CHARS]
    orch.store.add_event(
        run.id, run.agent_id, "info", f"queued {what} {run.id} withdrawn: {preview}"
    )
    # Its runner sees the run gone at its next poll and exits (runner.wait_for_turn);
    # no signal: it may be in the middle of reconcile or a notification launch.
    # Not for the withdrawn run (it is gone), but the agent may now be settled.
    orch.run_ended(run.id, run.agent_id)
    return run


def replace_message(orch: Facade, run_id: int, message: str, sender: Any = ANYONE) -> Run:
    """Replace the text of a queued message that has not started; the agent gets the
    new text when its turn starts. `sender` as in `withdraw`."""
    if not message.strip():
        raise OrchestratorError("the new text is empty (withdraw the message instead)")
    try:
        return orch.store.replace_queued(run_id, message, sender)
    except ValueError as exc:
        raise OrchestratorError(f"cannot edit: {exc}") from None
