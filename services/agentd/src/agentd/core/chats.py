"""A project's chats, as the IDE lists them (ADR 0013): a chat is a task, that is, a lead at
the top of its project's tree and every agent below it. The project's long-lived lead
(dispatch.lead) is no chat, nor is a lead that works inside another one's task.

A chat starts without a worktree: its lead reads the main checkout and answers a question, or
does a quick action (quick_actions.py), there. When a change is asked for, the first worker it starts creates the task's worktree
(task_workflow.shared_worktree), which is then the chat's. In a folder without Git nothing would
hold what an agent changed there, so the lead gets a copy of the folder at once (folders.py), and
its agents work in that; one that holds repositories waits until a workflow is picked.

A chat's state (ADR 0015) is `waiting` while an agent of it asks the owner something, else
`working` while a turn of it is queued or running, or its workflow runs a check, else `waiting` when
its worktree could not be set up and the owner has said nothing since (worktree_setup.py), else what is set
on it (chat_state.py: done, or back to working), else `working` until what follows its last turn is
decided (Store.at_work), else `in_review`: its agents have finished and
the owner has not. So it changes with the events themselves; only the idle rule (auto_done) needs
a pass of its own."""

from __future__ import annotations

import re
import sys
import time
from datetime import timedelta
from pathlib import Path
from typing import Any, Protocol

from .. import (
    automation,
    branch_names,
    chat_ports,
    chat_state,
    checklists,
    copies,
    decisions,
    done_rounds,
    git,
    record,
    repo_trees,
    settings,
    step_runs,
    task_workflow,
    workflow_picks,
    workflows,
)
from ..errors import NeedsConfirmation, OrchestratorError
from ..models import Agent, Project, Run
from ..store import Store
from ..timeline import AgentRuns
from . import (
    access,
    auto_pick,
    diagram_views,
    folders,
    launcher,
    lifecycle,
    memories,
    ports,
    steps,
    worktree_setup,
    worktrees,
)
from .archive import due
from .chat_titles import TRIAL_TITLE
from .dispatch import LEAD_ROLE


class Facade(Protocol):
    """What these functions use of the facade (they are its methods)."""

    store: Store

    def project(self, name: str) -> Project: ...

    def spawn(self, project_name: str, task: str, **options: Any) -> tuple[Agent, Run]: ...

    def unsaved(self, agent: Agent, deadline: float | None = None) -> str | None: ...

    def archive(self, agent_id: str, confirm: bool = False) -> dict[str, Any]: ...

    def dev_server_stop(self, agent_id: str, name: str | None = None) -> list[dict]: ...

    def stop(self, agent_id: str) -> int: ...

    def delete_task(self, lead: Agent) -> list[str]: ...

    def auto_done(self) -> list[str]: ...

    def settle_chats(self) -> list[str]: ...

    def clear_worktrees(self) -> list[str]: ...

    def tidy_worktrees(self) -> bool: ...

    def refresh_map(self, project: Project) -> None: ...

    def send(self, agent_id: str, message: str) -> Run: ...

    def start_chat(self, project_name: str, message: str, **options: Any) -> dict[str, Any]: ...

    def _launch(self, run: Run) -> None: ...


WORKING, WAITING, IN_REVIEW, DONE = "working", "waiting", "in_review", "done"
STOP, WAIT = "stop", "wait"  # what marking a chat done does with its running agents
STOP_PASSES = 3  # a stopped agent's parent may be woken by it, and is stopped in turn
# The idle rule runs from the listings, as the automatic archive check does (archive.tidy).
AUTO_DONE_EVERY = 300.0
AUTO_DONE_BUDGET = 5.0  # seconds; the chats not checked by then are checked next time
# So does the removal of finished chats' worktrees, less often: it looks at each one it kept.
CLEAR_AFTER = timedelta(days=30)  # after the chat was marked done; an archived one's at once
CLEAR_EVERY = 3600.0
TITLE_CHARS = 60  # of a title made from a message
TITLE_LIMIT = 200  # of one the owner gives


def title_of(message: str) -> str:
    """A chat's title from its first message, until a model has summed it up (chat_titles.py)
    or the owner gives one: its first line with words in it, without
    Markdown's leading marks, cut at a word."""
    for line in message.splitlines():
        text = " ".join(re.sub(r"^[\s#>*+\-`]+", "", line).split())
        if re.search(r"\w", text):
            break
    else:
        return "New chat"
    if len(text) <= TITLE_CHARS:
        return text
    cut = text[: TITLE_CHARS - 1]
    if text[TITLE_CHARS - 1] != " " and " " in cut:
        cut = cut[: cut.rindex(" ")]
    return cut.rstrip(" ,.;:") + "…"


def checking(orch: Facade) -> list[str]:
    """The chats whose work a process judges, joins or checks now, or whose last turn or check
    has ended with what follows it not decided yet: they work, with no turn."""
    store = orch.store
    checked = _checked(store)  # before `settling`, which a check ends in
    _, settling = store.at_work()  # first: what follows is there once an agent is not in it
    settled_by = (task_workflow.chat_lead(store, agent_id) for agent_id in settling)
    return sorted({lead.id for lead in settled_by if lead} | checked | _checked(store))


def _checked(store: Store) -> set[str]:
    """The chats whose work a process judges, joins or checks now."""
    return step_runs.checking(store) | done_rounds.checking(store)


def leads(store: Store, agents: list[Agent]) -> list[Agent]:
    """The leads of the chats among a project's agents (archived ones included), in their
    order: a lead started for one task, below no other agent of the project."""
    ids = {agent.id for agent in agents}
    return [
        agent
        for agent in agents
        if agent.parent_id not in ids
        and task_workflow.leads_task(agent)
        and task_workflow.is_lead(store, agent)
    ]


class _Reader:
    """A project's agents and what tells their chats' state, each read once for a listing."""

    def __init__(self, orch: Facade, project: Project) -> None:
        self.store = orch.store
        self.project = project
        # Before the agents: a pick that ends in between then shows the workflow recorded on its
        # lead, not `default`.
        self.unpicked = {pick.chat_id: pick for pick in workflow_picks.unstarted(self.store)}
        self.agents = self.store.list_agents(project.name)
        self.archived = self.store.archived(project.name)
        self.activity = self.store.last_activity()
        # Before the turns too: a check that ends before they are read is in `settling` then, or has
        # moved the chat on to a turn or a question.
        checked = _checked(self.store)
        # Before the questions and the checks: they are there once an agent is in neither.
        self.busy, self.settling = self.store.at_work()
        self.settling |= checked
        # A memory card is the owner's to answer whenever: no chat waits for it.
        self.asking = {
            decision.agent_id
            for decision in decisions.listing(self.store)
            if decision.kind != memories.KIND
        }
        self.checking = _checked(self.store)
        self.set = chat_state.read(self.store)
        self.trees = repo_trees.of_project(self.store, project.name)
        self.ports = chat_ports.ranges(self.store)
        self.servers = chat_ports.servers(self.store)
        self.not_set_up = worktree_setup.unanswered(self.store)
        self._shared: dict[str, bool] = {}
        self._planned: dict[str, bool] = {}

    def chats(self) -> list[Agent]:
        return leads(self.store, self.agents)

    def team(self, lead: Agent) -> list[Agent]:
        """Every agent below the lead, in the order they were started."""
        below = access.descendants(self.agents, lead.id)
        return [agent for agent in self.agents if agent.id in below]

    def ids(self, lead: Agent) -> set[str]:
        return {lead.id, *(agent.id for agent in self.team(lead))}

    def is_set(self, lead: Agent) -> chat_state.Set:
        return self.set.get(lead.id) or chat_state.Set()

    def state(self, lead: Agent) -> str:
        """The chat's state (see the module)."""
        ids = self.ids(lead)
        if ids & self.asking:
            return WAITING
        if ids & self.busy or lead.id in self.checking:
            return WORKING
        if lead.id in self.not_set_up:
            return WAITING
        if mark := self.is_set(lead).mark:
            return {chat_state.DONE: DONE, chat_state.WORKING: WORKING}.get(mark, IN_REVIEW)
        return WORKING if ids & self.settling else IN_REVIEW

    def view(self, lead: Agent) -> dict[str, Any]:
        team = self.team(lead)
        ids = {lead.id, *(agent.id for agent in team)}
        host = self._host(lead, team)
        given = self.is_set(lead)
        done = {"at": given.marked_at, "how": given.how}
        pick = self.unpicked.get(lead.id) if lead.workflow is None else None  # on Auto
        picking = pick is not None
        in_folder = host is not None and folders.on_checkouts(self.store, host, self.project)
        return {
            "id": lead.id,
            "title": lead.title or lead.name,
            "state": self.state(lead),
            "marked_done": done if given.mark == chat_state.DONE else None,
            "snoozed_until": given.snoozed_until if given.snoozed else None,
            "archived": lead.id in self.archived,
            "lead": {
                "id": lead.id,
                "provider": lead.provider,
                "status": AgentRuns.read(self.store, lead.id).state()[0],
            },
            "workflow": None if picking else lead.workflow or task_workflow.DEFAULT,
            "needs_no_workflow": pick is not None and pick.workflow == workflow_picks.NONE,
            "plans": not picking and self._plans(lead),
            "diagrams": diagram_views.chat_drawn_at(lead.id),
            "planned": diagram_views.planned_groups(lead.id) if lead.plan_state else [],
            "branch": (host.branch or None) if host else None,
            "worktree": self.project.path if in_folder else host.cwd if host else None,
            "worktree_agent": host.id if host else None,
            "copy": folders.view(host),
            "repos": [
                tree.view()
                for tree in (self.trees.get(host.id, []) if host else [])
                if tree.changed
            ],
            "agents": len(ids),
            "ports": self.ports[lead.id].view() if lead.id in self.ports else None,
            "setup_failed": [
                repo or self.project.name for repo in self.not_set_up.get(lead.id, [])
            ],
            "servers": [ports.server_view(s) for s in self.servers if s.chat_id == lead.id],
            "created_at": lead.created_at,
            "last_activity": max(self.activity.get(agent_id) or "" for agent_id in ids),
        }

    def _host(self, lead: Agent, team: list[Agent]) -> Agent | None:
        """The agent whose worktree is the chat's: the lead, else, as the task's workers
        choose it (task_workflow.shared_worktree), the first one of its own task that owns
        one, an archived one last. None: there is none yet, or each worker has its own."""
        if lead.owns_worktree:
            return lead
        owners = [agent for agent in team if agent.owns_worktree]
        if not owners or not self._shares(lead):
            return None
        inner = [agent for agent in team if task_workflow.is_lead(self.store, agent)]
        others = {agent.id for agent in inner}  # a sub-lead's team is a task of its own
        for sub in inner:
            others |= access.descendants(self.agents, sub.id)
        owners = [agent for agent in owners if agent.id not in others]
        return min(owners, key=lambda agent: agent.id in self.archived, default=None)

    def _shares(self, lead: Agent) -> bool:
        """Whether the workers of the lead's task share its worktree (its workflow's `team`:
        the one its run pinned, task_workflow.of_lead)."""
        if lead.id not in self._shared:
            try:
                team = task_workflow.of_lead(self.store, lead, self.project.path).team
            except workflows.WorkflowError:
                team = {}
            self._shared[lead.id] = team.get("worktrees") == task_workflow.SHARED
        return self._shared[lead.id]

    def _plans(self, lead: Agent) -> bool:
        """Whether the chat's lead plans for the owner's review first: it is in plan review (its
        profile's Plan first, or its workflow's plan gate), or its team has the plan gate. A plan
        that is a step's is none."""
        if lead.plan_state is not None:
            return True
        if lead.id not in self._planned:
            try:
                gates = task_workflow.of_lead(self.store, lead, self.project.path).gates
            except workflows.WorkflowError:
                gates = {}
            planned = task_workflow.in_effect(self.store, task_workflow.Gates.of(gates))
            self._planned[lead.id] = planned.plan
        return self._planned[lead.id]


def _find(orch: Facade, project_name: str, chat_id: str) -> tuple[_Reader, Agent]:
    reader = _Reader(orch, orch.project(project_name))
    for lead in reader.chats():
        if lead.id == chat_id:
            return reader, lead
    raise OrchestratorError(f"unknown chat '{chat_id}' in project '{reader.project.name}'")


def chat_lead(orch: Facade, project_name: str, chat_id: str) -> Agent:
    """The chat's lead; an error when the project has no such chat."""
    return _find(orch, project_name, chat_id)[1]


def chat_list(
    orch: Facade, project_name: str, archived: bool = False, snoozed: bool = False
) -> list[dict[str, Any]]:
    """The project's chats, the last active first, without the archived and the snoozed ones;
    with `archived` only the archived ones, with `snoozed` only the snoozed ones: {id, title,
    state, marked_done, snoozed_until, archived, lead: {id, provider, status}, workflow, plans,
    diagrams, planned, branch, worktree, worktree_agent, copy, repos, agents, ports, setup_failed, servers,
    created_at, last_activity}.
    `id` is the lead's. `state`: see the module; a plan review counts as a question.
    `marked_done`: {at, how} once the owner (`manual`) or the idle rule (`auto`) marked it
    done, also while its agents still finish, else null. `lead.status` tells how the lead's
    last turn ended.
    `workflow` is null while the lead of a chat on Auto picks it (core/auto_pick.py), and while what
    you ask needs none, `needs_no_workflow`. `worktree` is then the folder itself in one of several
    repositories.
    `plans`: its lead is in plan review, or its workflow has a plan gate. `diagrams`: when its last diagram
    was drawn, null while it has none; `planned`: while a plan is in review, the repositories its
    diagram changes something in. `branch`, `worktree` and `worktree_agent` (whose it is,
    maybe archived) are null while the chat has none; `copy` (folders.view), in a folder without
    Git, is what `worktree` is then. `repos`: in a folder of several repositories, those the chat
    changed, as of its last turn (repo_trees.measure): [{name, branch, base, added, removed,
    merged, edited_by, tests}] (repo_trees.Tree); else empty. `ports`
    ({first, last}) until something of it needed one; `setup_failed`: the repositories whose worktree
    could not be set up, until the owner says something in the chat; `servers`: what runs for it, on any
    port (ports.server_view). First runs the idle rule, clear_worktrees and the map's redraw (refresh_map) when they are due."""
    project = orch.project(project_name)
    orch.store.reconcile()
    auto_pick.resume(orch.store, orch._launch)  # a chat on Auto whose pick turn a crash left
    steps.resume(orch.store, orch._launch)  # what a crash or a sleep left of a workflow's run
    lifecycle.resume_checks(orch.store, orch._launch)  # and of the checks of a chat's work
    orch.settle_chats()
    orch.tidy_worktrees()
    orch.refresh_map(project)
    reader = _Reader(orch, project)
    views = [
        reader.view(lead)
        for lead in reader.chats()
        if (lead.id in reader.archived) == archived
        and (archived or reader.is_set(lead).snoozed == snoozed)
    ]
    return sorted(views, key=lambda view: view["last_activity"], reverse=True)


def search_chats(orch: Facade, project_name: str, query: str) -> list[dict[str, Any]]:
    """The project's chats, archived ones included, whose title or record holds every word of
    `query` in any case (record.search: in one entry), the last active first: {chat, count,
    matches}, `chat` as in chat_list, `count` the entries found, `matches` the latest ones."""
    words = query.casefold().split()
    if not words:
        raise OrchestratorError("a search needs a text")
    project = orch.project(project_name)
    orch.store.reconcile()
    found = record.search(orch.store, project.name, query)
    reader = _Reader(orch, project)
    results = []
    for lead in reader.chats():
        title = (lead.title or lead.name).casefold()
        if lead.id in found or all(word in title for word in words):
            hits = found.get(lead.id) or {"count": 0, "matches": []}
            results.append({"chat": reader.view(lead), **hits})
    return sorted(results, key=lambda result: result["chat"]["last_activity"], reverse=True)


RECORD_PAGE, RECORD_PAGE_MAX = 200, 1000


def chat_record(
    orch: Facade,
    project_name: str,
    chat_id: str,
    before: int | None = None,
    limit: int = RECORD_PAGE,
) -> dict[str, Any]:
    """The chat's record (record.Entry), its whole team's: {entries, more}, the latest `limit`
    entries before the entry id `before`, oldest first; `more`: there are earlier ones."""
    _, lead = _find(orch, project_name, chat_id)
    count = max(1, min(limit, RECORD_PAGE_MAX))
    entries, more = record.entries(orch.store, lead.id, before, count)
    return {"entries": [entry.to_dict() for entry in entries], "more": more}


def chat_checklists(orch: Facade, project_name: str, chat_id: str) -> list[dict[str, Any]]:
    """How far each agent of the chat is, the lead first, then in the order they were started:
    {agent_id, name, status, source, steps: [{text, state}], done, total, updated_at}. `state`:
    pending, in_progress or done. `source`: `agent`, the list its CLI keeps (`updated_at`: when
    it last changed); `plan`, for an agent without one, what the lead's plan gives it; null: no
    steps. `status`: as in chat_list's `lead`."""
    reader, lead = _find(orch, project_name, chat_id)
    team = reader.team(lead)
    everyone = [lead, *team]
    statuses = {agent.id: AgentRuns.read(orch.store, agent.id).state()[0] for agent in everyone}
    own = {key: kept for key, kept in checklists.read(orch.store, statuses).items() if kept.steps}
    planned = (
        checklists.from_plan(orch.store, lead, team, statuses) if len(own) < len(everyone) else {}
    )
    views = []
    for agent in everyone:
        kept = own.get(agent.id)
        steps = kept.steps if kept else planned.get(agent.id, [])
        views.append(
            {
                "agent_id": agent.id,
                "name": agent.name,
                "role": agent.role,
                "purpose": agent.purpose,
                "status": statuses[agent.id],
                "source": "agent" if kept else "plan" if steps else None,
                "steps": [{"text": step["text"], "state": step["state"]} for step in steps],
                "done": sum(step["state"] == checklists.DONE for step in steps),
                "total": len(steps),
                "updated_at": kept.updated_at if kept else None,
            }
        )
    return views


def start_chat(
    orch: Facade,
    project_name: str,
    message: str,
    *,
    workflow: str | None = None,
    provider: str | None = None,
    model: str | None = None,
    effort: str | None = None,
    branch: str | None = None,
    repo: str | None = None,
    profile: str | None = None,
    trial: bool = False,
) -> dict[str, Any]:
    """Start a chat from its first message: a lead without a worktree, in a folder without Git
    with a copy of it (see the module), with
    the project's defaults for what is not given, titled from the message. `branch`: the
    local branch its worktrees start from, else the project's base branch; in a folder of several
    repositories, the one of `repo` that its worktree there starts from. `profile`: an
    automation preset for this chat alone, else the project's profile. `workflow`: `none` for a chat
    that changes no file, whatever the project's own is. `trial`: the
    workflow editor's try of `workflow`, one with steps, on an issue: titled `Trial: …`, and
    its end checks the rules and delivers nothing (core/step_end.py). Returns {chat, run_id,
    note}; `note`: what choosing the provider had to tell, else null."""
    project = orch.project(project_name)
    # Without Git, create_agent refuses any branch as the base of the lead's copy.
    if (
        branch
        and project.git
        and not (git.valid_branch(branch) and git.branch_exists(project.path, branch))
    ):
        raise OrchestratorError(f"{project.name} has no branch '{branch}'")
    if repo and not branch:
        raise OrchestratorError("'repo' says which repository 'branch' is in: name one")
    if trial and not workflow:
        raise OrchestratorError("a trial names the workflow it tries")
    if profile is not None:
        try:
            automation.check_preset(profile)
        except ValueError as exc:
            raise OrchestratorError(str(exc)) from None
    title = title_of(f"{TRIAL_TITLE}{title_of(message)}" if trial else message)
    lead, run = orch.spawn(
        project_name,
        message,
        name=title,
        title=title,
        role=LEAD_ROLE,
        worktree=not project.git,
        base=branch,
        repo=repo,
        workflow=workflow,
        provider=provider,
        model=model,
        effort=effort,
        profile=profile,
        trial=trial,
    )
    reader, found = _find(orch, project_name, lead.id)
    return {"chat": reader.view(found), "run_id": run.id, "note": lead.provider_note}


def in_trial(orch: Facade, agent_id: str) -> bool:
    """Whether the agent works in a chat that tries a workflow (start_chat's `trial`)."""
    agent = orch.store.get_agent(agent_id)
    lead = task_workflow.lead_of(orch.store, agent) if agent and agent.project else None
    run = step_runs.latest(orch.store, lead.id) if lead else None
    return run is not None and run.trial


def rename_chat(orch: Facade, project_name: str, chat_id: str, title: Any) -> dict[str, Any]:
    """Give the chat another title, which no model replaces; returns the chat."""
    given = " ".join(title.split()) if isinstance(title, str) else ""
    if not given:
        raise OrchestratorError("a chat's title is a text that is not empty")
    if len(given) > TITLE_LIMIT:
        raise OrchestratorError(f"a chat's title has at most {TITLE_LIMIT} characters")
    _, lead = _find(orch, project_name, chat_id)
    orch.store.set_title(lead.id, given)
    reader, lead = _find(orch, project_name, chat_id)
    return reader.view(lead)


def archive_chat(
    orch: Facade, project_name: str, chat_id: str, confirm: bool = False
) -> dict[str, Any]:
    """Archive the chat's lead (archive.archive: everything is kept, but for worktrees whose
    work is merged or pushed, see clear_worktrees; a message to it brings it back); refused while an agent of the chat has a turn queued or running. Work of any
    agent of it that is not merged needs `confirm`, else NeedsConfirmation names it. The
    other agents stay as they are, so that a chat brought back goes on in its worktree; their
    dev servers are stopped."""
    reader, lead = _find(orch, project_name, chat_id)
    team = reader.team(lead)
    if not confirm and not {lead.id, *(agent.id for agent in team)} & reader.busy:
        held = [
            f"{agent.id} has {unsaved}"
            for agent in [lead, *team]
            if agent.id not in reader.archived and (unsaved := orch.unsaved(agent))
        ]
        if held:
            raise NeedsConfirmation("; ".join(held))
    orch.archive(lead.id, confirm=True)
    for agent in team:
        orch.dev_server_stop(agent.id)
    return {"archived": lead.id}


def _view(orch: Facade, project_name: str, chat_id: str) -> dict[str, Any]:
    reader, lead = _find(orch, project_name, chat_id)
    return reader.view(lead)


def mark_chat_done(
    orch: Facade, project_name: str, chat_id: str, running: str | None = None
) -> dict[str, Any]:
    """Mark the chat done; returns the chat. While agents of it work, `running` says what
    happens to them: STOP them, or WAIT: they finish, and the chat is done then; without it,
    NeedsConfirmation names them. Refused while the chat waits for the owner's answer. A later
    message from outside the chat, an answer included, brings it back to working."""
    if running not in (None, STOP, WAIT):
        raise OrchestratorError(f"'running' must be '{STOP}' or '{WAIT}'")
    orch.store.reconcile()
    reader, lead = _find(orch, project_name, chat_id)
    ids = reader.ids(lead)
    if ids & reader.asking:
        raise OrchestratorError("the chat waits for your answer: answer or withdraw it first")
    if running == STOP:
        _stop_all(orch, project_name, chat_id)
    if not chat_state.mark(orch.store, lead.id, chat_state.DONE, () if running == WAIT else ids):
        busy = {run.agent_id for run in orch.store.active_runs()}
        names = ", ".join(sorted(ids & busy)) or "an agent of the chat"
        raise NeedsConfirmation(f"still working: {names}")
    host = reader._host(lead, reader.team(lead))
    repo_trees.measure(orch.store, reader.trees.get(host.id, []) if host else [])
    return _view(orch, project_name, chat_id)


def _stop_all(orch: Facade, project_name: str, chat_id: str) -> None:
    """Stop every turn of the chat, the last started agents first and the lead last. An error
    leaves those stopped that were."""
    for _ in range(STOP_PASSES):
        reader, lead = _find(orch, project_name, chat_id)
        working = [agent for agent in [lead, *reader.team(lead)] if agent.id in reader.busy]
        if not working:
            return
        for agent in reversed(working):
            orch.stop(agent.id)
    reader, lead = _find(orch, project_name, chat_id)
    if left := sorted(reader.ids(lead) & reader.busy):
        raise OrchestratorError(f"{', '.join(left)} could not be stopped; try again")


def mark_chat_working(orch: Facade, project_name: str, chat_id: str) -> dict[str, Any]:
    """Move a chat in review, or a done one, back to working, where it stays until its agents
    have worked again; returns the chat. While they work it only takes a done mark off."""
    orch.store.reconcile()
    reader, lead = _find(orch, project_name, chat_id)
    busy = reader.ids(lead) & reader.busy
    chat_state.mark(orch.store, lead.id, None if busy else chat_state.WORKING)
    return _view(orch, project_name, chat_id)


def snooze_chat(orch: Facade, project_name: str, chat_id: str, until: Any = None) -> dict[str, Any]:
    """Hide the chat from the list until `until` (chat_state.wake_time; None: for a week), or
    until a message from outside it; returns the chat. Its state goes on changing meanwhile,
    and its questions show in the inbox."""
    _, lead = _find(orch, project_name, chat_id)
    try:
        end = chat_state.week() if until is None else chat_state.wake_time(until)
    except ValueError as exc:
        raise OrchestratorError(str(exc)) from None
    chat_state.snooze(orch.store, lead.id, end)
    return _view(orch, project_name, chat_id)


def unsnooze_chat(orch: Facade, project_name: str, chat_id: str) -> dict[str, Any]:
    """Show a snoozed chat again; returns the chat."""
    _, lead = _find(orch, project_name, chat_id)
    chat_state.snooze(orch.store, lead.id, None)
    return _view(orch, project_name, chat_id)


def delete_chat(
    orch: Facade, project_name: str, chat_id: str, confirm: bool = False
) -> dict[str, Any]:
    """Delete the chat for good: its record, its agents, their worktrees and local branches,
    merged or not; nothing on a remote. Refused while a turn of it is queued or running.
    Without `confirm`, NeedsConfirmation says what goes. Returns {deleted, agents}."""
    orch.store.reconcile()
    reader, lead = _find(orch, project_name, chat_id)
    if working := sorted(reader.ids(lead) & reader.busy):
        raise OrchestratorError(f"{', '.join(working)} has a queued or running turn: stop it first")
    if not confirm:
        team = [lead, *reader.team(lead)]
        parts = ["its record"]
        branches = [agent.branch for agent in team if agent.branch]
        for agent in team:
            trees = reader.trees.get(agent.id, [])
            branches += [f"{tree.branch} in {tree.name}" for tree in trees]
        if branches:
            parts.append(f"its worktrees and local branches ({', '.join(branches)})")
        if any(agent.owns_copy for agent in team):
            parts.append("its copy of the folder")
        text = f"This deletes '{lead.title or lead.name}' for good: {' and '.join(parts)}."
        lost = [f"{agent.id} has {held}" for agent in team if (held := orch.unsaved(agent))]
        raise NeedsConfirmation(f"{text} {'; '.join(lost)}." if lost else text)
    return {"deleted": lead.id, "agents": orch.delete_task(lead)}


def auto_done(orch: Facade) -> list[str]:
    """The idle rule: mark done, with a line in the chat that says so, each chat in review
    without a message, a turn or a commit for the project's `done_after_days`; a snooze counts
    as activity until it ends. A chat whose commits cannot be read stays. Returns the ids."""
    deadline = time.monotonic() + AUTO_DONE_BUDGET
    moved = []
    for project in orch.store.list_projects():
        days = settings.done_after(orch.store, project.name)
        if days <= 0:
            continue
        try:
            cutoff = chat_state.stamp(chat_state.clock() - timedelta(days=days))
        except OverflowError:  # longer than there are dates
            continue
        reader = _Reader(orch, project)
        for lead in reader.chats():
            if time.monotonic() >= deadline:
                return moved
            ids = reader.ids(lead)
            if (
                lead.id in reader.archived
                or reader.state(lead) != IN_REVIEW
                or max(reader.activity.get(agent_id) or "" for agent_id in ids) > cutoff
                or (reader.is_set(lead).snoozed_until or "") > cutoff
                or _committed_since(reader, ids, cutoff, deadline)
            ):
                continue
            note = f"Moved to Done: nothing happened here for {days:g} days."
            if chat_state.settle(orch.store, lead.id, ids, cutoff, note):
                moved.append(lead.id)
    return moved


def _committed_since(reader: _Reader, ids: set[str], cutoff: str, deadline: float) -> bool:
    """Whether a branch or worktree of these agents has a commit from after `cutoff`, or that
    could not be told."""
    places: list[tuple[str | Path, str | Path, str]] = []
    for agent in reader.agents:
        if agent.id in ids and agent.branch:
            places.append((reader.project.path, agent.cwd, agent.branch))
        for tree in reader.trees.get(agent.id, []) if agent.id in ids else []:
            if tree.repo.is_dir() and _own_commits(tree):
                places.append((tree.repo, tree.path, tree.branch))
    for place in places:
        try:
            made = git.last_commit(*place, deadline)
        except git.GitError, OSError, ValueError:
            return True
        if made is not None and chat_state.stamp(made) > cutoff:
            return True
    return False


def _own_commits(tree: repo_trees.Tree) -> bool:
    """Whether the chat changed the repository; one that cannot be read counts."""
    try:
        return repo_trees.touched(tree)
    except git.GitError, OSError:
        return True


def settle_chats(orch: Facade) -> list[str]:
    """Run `auto_done` if no process ran it in the last AUTO_DONE_EVERY seconds. Never raises;
    returns the ids moved."""
    if not due("auto-done.stamp", AUTO_DONE_EVERY):
        return []
    try:
        return orch.auto_done()
    except Exception as exc:
        print(f"moving idle chats to done failed: {exc!r}", file=sys.stderr)
        return []


def clear_worktrees(orch: Facade) -> list[str]:
    """Remove the worktrees of each chat that is archived, or done for CLEAR_AFTER, when
    nothing in them would be lost (git.disposable: clean, and merged or pushed), keeping
    their branches, with a line in the chat that says so. A chat with a turn, an open question,
    a workflow that goes on or an agent taken over keeps them. The chat's next turn checks them
    out again (worktrees.bring_back). Returns the ids of the agents whose worktrees went."""
    cutoff = _clear_cutoff()
    cleared: list[str] = []
    for project in orch.store.list_projects():
        reader = _Reader(orch, project)
        for lead in reader.chats():
            if not _finished_trees(reader, lead, cutoff):
                continue
            with worktrees.lock(wait=False) as held:
                if not held:  # a turn brings one back right now: next time
                    continue
                # Read again under the lock: what started since is seen, what starts now waits.
                owners = _finished_trees(_Reader(orch, project), lead, cutoff)
                gone = [each for each in owners if _clear(orch, project, each)]
            if gone:
                branches = [
                    agent.branch or branch_names.branch_of(orch.store, agent) for agent in gone
                ]
                names = ", ".join(f"`{branch}`" for branch in branches)
                note = f"Removed the worktree of {names}: merged or pushed. The branch stays."
                with orch.store.transaction() as conn:
                    record.chat_note(conn, lead.id, note)
                cleared += [agent.id for agent in gone]
    return cleared


def _clear_cutoff() -> str:
    return chat_state.stamp(chat_state.clock() - CLEAR_AFTER)


def _finished_trees(reader: _Reader, lead: Agent, cutoff: str) -> list[Agent]:
    """The agents of the chat whose worktrees may go, had they nothing to lose; [] unless the
    chat is archived or was marked done by `cutoff`, and nothing of it goes on."""
    given = reader.is_set(lead)
    done = given.mark == chat_state.DONE and given.marked_at is not None
    if lead.id not in reader.archived and not (done and given.marked_at <= cutoff):
        return []
    ids = reader.ids(lead)
    outside = {agent.cwd for agent in reader.agents if agent.id not in ids}
    owners = [
        agent
        for agent in reader.agents
        if agent.id in ids
        and agent.owns_worktree
        and (not agent.owns_copy or agent.id in reader.trees)
        and agent.cwd not in outside
        and Path(agent.cwd).is_dir()
    ]
    at_work = reader.asking | reader.busy | reader.settling
    if not owners or ids & at_work or lead.id in reader.checking:
        return []
    run = step_runs.latest(reader.store, lead.id)
    if run is not None and run.status == step_runs.RUNNING:
        return []
    return [] if any(reader.store.paused(agent_id) for agent_id in ids) else owners


def _clear(orch: Facade, project: Project, owner: Agent) -> bool:
    """Remove the agent's worktree if nothing would be lost; one that cannot be checked or
    removed stays."""
    try:
        if not worktrees.disposable(orch.store, project, owner):
            return False
        for agent in orch.store.list_agents(project.name):
            if agent.cwd == owner.cwd:  # its servers run in there
                orch.dev_server_stop(agent.id)
        worktrees.remove(orch.store, project, owner)
    except git.GitError, copies.CopyError, OSError:
        return False
    return True


def tidy_worktrees(orch: Facade) -> bool:
    """Start the process that runs `clear_worktrees`, when a finished chat has a worktree and
    none was started in the last CLEAR_EVERY seconds; whether it was. Never raises."""
    if not due("clear-worktrees.stamp", CLEAR_EVERY):
        return False
    try:
        cutoff = _clear_cutoff()
        for project in orch.store.list_projects():
            reader = _Reader(orch, project)
            if any(_finished_trees(reader, c, cutoff) for c in reader.chats()):
                launcher.launch_sweep()
                return True
    except Exception as exc:
        print(f"removing finished chats' worktrees failed: {exc!r}", file=sys.stderr)
    return False
