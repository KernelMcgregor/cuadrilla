"""Archiving agents: by hand (one, or all whose work is safe), restoring, deleting an
archived one, the automatic archive check of idle agents (budget and stamp), cleaning up a
task whose pull request was merged (its chat stays, archived), and removing a project whose
agents are all archived."""

from __future__ import annotations

import contextlib
import fcntl
import shutil
import sys
import time
from collections.abc import Callable, Collection, Mapping
from datetime import UTC, datetime, timedelta
from itertools import chain
from typing import Any, Protocol

from .. import (
    board,
    branch_flow,
    config,
    copies,
    decisions,
    done_rounds,
    git,
    messages,
    notify,
    record,
    repo_trees,
    roles,
    settings,
    step_runs,
    task_workflow,
)
from ..errors import ConfirmAgents, NeedsConfirmation, OrchestratorError
from ..models import Agent, Project, Run, RunStatus
from ..store import ARCHIVE_AUTO, ARCHIVE_MANUAL, Store
from . import bus, diagram_views, memories, steps, usage, worktrees
from .dispatch import LEAD_ROLE


class Facade(Protocol):
    """What these functions use of the facade (they are its methods)."""

    store: Store

    def project(self, name: str) -> Project: ...

    def agent(self, agent_id: str) -> Agent: ...

    def send(self, agent_id: str, message: str, *, sender: str | None = None) -> Run: ...

    def is_lead(self, agent: Agent) -> bool: ...

    def unsaved(self, agent: Agent, deadline: float | None = None) -> str | None: ...

    def _held(self, agent: Agent, undelivered: bool) -> Callable[[Any], str | None]: ...

    def _check_held(self, agent: Agent, undelivered: bool) -> str | None: ...

    def _archivable(self, agent: Agent) -> None: ...

    def auto_archive(self) -> list[str]: ...

    def stop(self, agent_id: str) -> int: ...

    def archive(self, agent_id: str, confirm: bool = False) -> dict[str, Any]: ...

    def remove(self, agent_id: str, delete_branch: bool = False) -> None: ...

    def dev_server_stop(self, agent_id: str, name: str | None = None) -> list[dict]: ...


# The automatic archive check runs from the listings (dashboard poll, `cuadrilla ps`,
# list_agents), at most once per AUTO_ARCHIVE_EVERY seconds across all processes, and stops
# checking further agents once it has spent AUTO_ARCHIVE_BUDGET seconds (the rest: next time).
AUTO_ARCHIVE_EVERY = 300.0
AUTO_ARCHIVE_BUDGET = 5.0
CLEANED_UP = "the task was cleaned up after its merge"  # on the questions the cleanup closes


def is_lead(orch: Facade, agent: Agent) -> bool:
    """A project lead (or any role that may run sub-agents). The role is read from the task's
    roles first; one that cannot be read counts as a lead's."""
    if agent.role == LEAD_ROLE:
        return True
    if agent.role.startswith(roles.MADE):  # its role is in its task's folder
        return False
    project = orch.store.get_project(agent.project) if agent.project else None
    try:
        return task_workflow.role_of(orch.store, agent, project.path if project else None).lead
    except Exception:
        return True


def unsaved(orch: Facade, agent: Agent, deadline: float | None = None) -> str | None:
    """What archiving would hide that is not safe: commits not merged into the
    project's base or work branch (on its own branch, or at its worktree's HEAD: detached or on
    another branch), uncommitted changes in its own worktree. None: an agent without a
    worktree of its own, or merged and clean. Never raises; a git error (a timeout, or
    `deadline` passed: see git.unsaved_work) is reported as not safe."""
    if not agent.owns_worktree or agent.project is None:
        return None
    project = orch.store.get_project(agent.project)
    if project is None:
        return "its project is no longer registered"
    if agent.owns_copy:
        try:
            return " and ".join(_held_in_workspace(orch, project, agent, {}, deadline)) or None
        except (copies.CopyError, git.GitError, OSError, ValueError) as exc:
            return f"its work could not be checked ({exc})"
    try:
        commits, changes = git.unsaved_work(
            project.path, agent.cwd, agent.branch, project.base_branch, deadline
        )
        into = project.base_branch
        if commits and (work := _work(orch, project)):  # it may have landed there instead
            commits, changes = git.unsaved_work(
                project.path, agent.cwd, agent.branch, project.base_branch, deadline, (work,)
            )
            into = f"{into} or {work}"
    except (git.GitError, OSError, ValueError) as exc:
        return f"its work could not be checked ({exc})"
    parts = []
    if commits:
        plural = "commit" if commits == 1 else "commits"
        parts.append(
            f"{commits} {plural} not merged into {into}"
            f" (on {agent.branch} or checked out in its worktree)"
        )
    if changes:
        plural = "change" if changes == 1 else "changes"
        parts.append(f"{changes} uncommitted {plural} in {agent.cwd}")
    return " and ".join(parts) or None


def _work(orch: Facade, project: Project) -> str | None:
    """The project's work branch, when that is not the one it was added on."""
    ref = branch_flow.start_ref(orch.store, project, project.path)
    return ref if ref != project.base_branch else None


def _held_in_workspace(
    orch: Facade,
    project: Project,
    agent: Agent,
    merged: Mapping[str, str],
    deadline: float | None = None,
) -> list[str]:
    """What would be lost with the agent's copy of a folder without Git and the worktrees of the
    repositories in it, in words; `merged`: by repository, the commit its work is merged at, in
    place of its base. Raises CopyError, GitError, OSError."""
    held = []
    for tree in repo_trees.read(orch.store, agent):
        if found := repo_trees.held(tree, merged.get(tree.name), deadline):
            held.append(found)
    if count := copies.changed(copies.of(project.name, agent.id, agent.cwd)):
        files = "file" if count == 1 else "files"
        held.append(f"{count} changed {files} not applied to {project.path}")
    return held


def _held(orch: Facade, agent: Agent, undelivered: bool) -> Callable[[Any], str | None]:
    """A check for Store.archive, inside its transaction: why the agent must not be
    archived now, or None. An agent owning a worktree in which another agent works is
    held; with `undelivered`, also one whose parent has not received a result of it
    yet (notify: deliverable runs; delivered by a notification or wait_for_agents), and
    one that a parallel block which has not ended still needs: the chat's worktree is the
    first one that is not archived (task_workflow.shared_worktree)."""

    def held(conn: Any) -> str | None:
        if agent.owns_worktree:
            row = conn.execute(
                "SELECT a.id FROM agents a JOIN runs r ON r.agent_id = a.id"
                " WHERE a.cwd = ? AND a.id != ? AND r.status IN (?, ?) LIMIT 1",
                (agent.cwd, agent.id, RunStatus.WAITING.value, RunStatus.RUNNING.value),
            ).fetchone()
            if row:
                return f"{row['id']} works in its worktree"
        if done_rounds.is_checked(conn, agent.id):
            return "its work is being checked"
        if undelivered and agent.parent_id:
            for kid in notify.children(conn, agent.parent_id):
                if kid.id == agent.id and kid.deliverable:
                    return f"{agent.parent_id} has not received its result yet"
        if undelivered and step_runs.in_open_block(conn, agent.id):
            return "the parallel steps it belongs to have not ended"
        return None

    return held


def _check_held(orch: Facade, agent: Agent, undelivered: bool) -> str | None:
    with orch.store.connection() as conn:
        return orch._held(agent, undelivered)(conn)


def _archivable(orch: Facade, agent: Agent) -> None:
    if agent.project is None:
        raise OrchestratorError("the orchestrator is not archived")
    if orch.store.archived(agent.project).get(agent.id):
        raise OrchestratorError(f"{agent.id} is archived already")


def archive(orch: Facade, agent_id: str, confirm: bool = False) -> dict[str, Any]:
    """Archive an agent by hand: hidden from the default listings, everything kept
    (record, runs, logs, branch, worktree); a message to it or `restore` brings it
    back. Refused while it or a descendant has a queued or running turn. Work that is
    not merged needs `confirm` (else NeedsConfirmation says what it is)."""
    agent = orch.agent(agent_id)
    orch._archivable(agent)
    busy = f"{agent.id} or one of its agents has a queued or running turn"
    if orch.store.active_runs(agent.id) or orch.store.active_descendants(agent.id):
        raise OrchestratorError(busy)
    if held := orch._check_held(agent, undelivered=False):
        raise OrchestratorError(f"{agent.id} cannot be archived now: {held}")
    unsaved = orch.unsaved(agent)
    if unsaved and not confirm:
        raise NeedsConfirmation(f"{agent.id} has {unsaved}")
    refused = orch.store.archive(agent.id, ARCHIVE_MANUAL, held=orch._held(agent, False))
    if refused:
        raise OrchestratorError(busy if refused is True else f"{agent.id}: {refused}")
    _stop_dev_servers(orch, agent.id)
    return {"archived": agent.id, "unsaved": unsaved}


def restore(orch: Facade, agent_id: str) -> dict[str, Any]:
    agent = orch.agent(agent_id)
    if not orch.store.restore(agent.id):
        raise OrchestratorError(f"{agent.id} is not archived")
    return {"restored": agent.id}


def archive_safe(orch: Facade, project_name: str | None = None) -> dict[str, Any]:
    """Archive by hand every agent (of one project) whose work is safe and which is not
    working: no worktree of its own, or its branch merged and its worktree clean.
    Project leads and the orchestrator are left alone, and so is an agent whose parent
    has not received its result yet, in whose worktree another agent works, or whose
    parallel steps have not ended. Returns the ids archived and, for the others that are
    idle, why they were kept."""
    if project_name:
        orch.project(project_name)
    archived, kept = [], {}
    marks = orch.store.archived(project_name)
    for agent in orch.store.list_agents(project_name):
        if agent.project is None or agent.id in marks or orch.is_lead(agent):
            continue
        if orch.store.active_runs(agent.id) or orch.store.active_descendants(agent.id):
            continue
        reason = orch._check_held(agent, undelivered=True) or orch.unsaved(agent)
        if not reason:
            refused = orch.store.archive(agent.id, ARCHIVE_MANUAL, held=orch._held(agent, True))
            reason = refused if isinstance(refused, str) else None
            if refused is None:
                archived.append(agent.id)
                _stop_dev_servers(orch, agent.id)
        if reason:
            kept[agent.id] = reason
    return {"archived": archived, "kept": kept}


def auto_archive(orch: Facade) -> list[str]:
    """Archive every agent that is idle and safe for long enough (see `tidy`): no turn
    queued or running in it or below it (or in its worktree), last activity older than
    the project's `archive_after_hours`, its work safe (`unsaved`), its results
    received by its parent, its parallel steps ended, not a lead, not the orchestrator. The
    whole pass, git included, ends within AUTO_ARCHIVE_BUDGET (plus git.KILL_GRACE when a
    git call had to be killed); agents not checked by then are checked next time. Returns
    the ids archived."""
    deadline = time.monotonic() + AUTO_ARCHIVE_BUDGET
    marks = orch.store.archived()
    activity = orch.store.last_activity()
    hours: dict[str, float] = {}
    candidates = []
    for agent in orch.store.list_agents():
        if agent.project is None or agent.id in marks:
            continue
        if agent.project not in hours:
            hours[agent.project] = settings.archive_after(orch.store, agent.project)
        if hours[agent.project] <= 0:
            continue
        cutoff = (datetime.now(UTC) - timedelta(hours=hours[agent.project])).isoformat(
            timespec="seconds"
        )
        if (activity.get(agent.id) or "") <= cutoff:
            candidates.append((activity.get(agent.id) or "", agent, cutoff))
    archived = []
    for _, agent, cutoff in sorted(candidates, key=lambda item: item[0]):
        if time.monotonic() >= deadline:
            break
        if orch.is_lead(agent) or orch.store.active_runs(agent.id):
            continue
        if orch.store.active_descendants(agent.id) or orch._check_held(agent, True):
            continue
        if orch.unsaved(agent, deadline) or time.monotonic() >= deadline:
            continue
        held = orch._held(agent, undelivered=True)
        if orch.store.archive(agent.id, ARCHIVE_AUTO, idle_since=cutoff, held=held) is None:
            archived.append(agent.id)
            _stop_dev_servers(orch, agent.id)
    return archived


def _stop_dev_servers(orch: Facade, agent_id: str) -> None:
    """Stop the dev servers of an agent that was just archived or is being deleted: they end
    with its task. The archive or the deletion goes on even if this fails."""
    try:
        orch.dev_server_stop(agent_id)
    except Exception as exc:
        print(f"stopping the dev servers of {agent_id} failed: {exc!r}", file=sys.stderr)


def due(name: str, every: float) -> bool:
    """Whether a periodic pass is due: True (and the stamp file `name` under ORCH_HOME
    renewed) when no process stamped it in the last `every` seconds; False while another
    process holds its lock (it is stamping right now). Never raises."""
    try:
        with open(config.home() / name, "a+") as stamp:
            fcntl.flock(stamp, fcntl.LOCK_EX | fcntl.LOCK_NB)  # held: another one checks
            stamp.seek(0)
            try:
                elapsed = time.time() - float(stamp.read().strip() or 0)
            except ValueError:  # unreadable: check now and write a fresh one
                elapsed = every
            if abs(elapsed) < every:  # a clock set back far: check
                return False
            stamp.seek(0)
            stamp.truncate()
            stamp.write(f"{time.time():.3f}\n")
    except OSError:  # BlockingIOError too: another process is checking right now
        return False
    return True


def tidy(orch: Facade) -> list[str]:
    """Run `auto_archive` if no process ran it in the last AUTO_ARCHIVE_EVERY seconds
    (a stamp file under ORCH_HOME, taken under a lock, so concurrent callers skip).
    Never raises; returns the ids archived."""
    if not due("auto-archive.stamp", AUTO_ARCHIVE_EVERY):
        return []
    try:
        return orch.auto_archive()
    except Exception as exc:
        print(f"automatic archiving failed: {exc!r}", file=sys.stderr)
        return []


def remove(orch: Facade, agent_id: str, delete_branch: bool = False) -> None:
    """Delete an archived agent together with the worktree it owns (stopped first).
    Only archived agents are deleted: archive one first."""
    agent = orch.agent(agent_id)
    if not orch.store.archived(agent.project).get(agent.id):
        raise OrchestratorError(f"{agent.id} is not archived; only archived agents are deleted")
    orch.stop(agent.id)
    _stop_dev_servers(orch, agent.id)
    if agent.owns_worktree:
        project = orch.project(agent.project)
        sharing = [
            other.id
            for other in orch.store.list_agents(agent.project)
            if other.id != agent.id and other.cwd == agent.cwd
        ]
        if sharing:
            raise OrchestratorError(
                f"worktree is shared with {', '.join(sharing)}; remove those agents first"
            )
        with worktrees.lock():  # a turn that starts now waits (worktrees.bring_back)
            if orch.store.active_runs(agent.id):
                raise OrchestratorError(f"{agent.id} has a queued or running turn")
            try:
                if agent.owns_copy:
                    repo_trees.remove(orch.store, agent, delete_branch)
                    copies.remove(copies.of(project.name, agent.id, agent.cwd))
                else:
                    git.remove_worktree(
                        project.path, agent.cwd, agent.branch if delete_branch else None
                    )
            except (git.GitError, OSError) as exc:
                raise OrchestratorError(str(exc)) from None
    asked = _open_decisions(orch, agent)
    decisions.withdraw_all(orch.store, agent.id, decisions.REMOVED)
    messages.withdraw_all(orch.store, agent.id)
    orch.store.delete_agent(agent.id)
    shutil.rmtree(config.agent_files_dir(agent.id), ignore_errors=True)  # a provider's files
    _tell_askers(orch, asked)


def _open_decisions(orch: Facade, agent: Agent) -> list[decisions.Decision]:
    asked = decisions.asked_by(orch.store, agent.id)
    return [decision for decision in asked if decision.state == decisions.OPEN]


def _tell_askers(orch: Facade, withdrawn: list[decisions.Decision]) -> None:
    """Tell those whose messages were forwarded as these decisions to wait for no answer."""
    for decision in withdrawn:
        if not decision.for_message:
            continue
        if (message := messages.get(orch.store, decision.for_message)) is not None:
            with contextlib.suppress(OrchestratorError):
                bus.withdrawn(orch, message, decision.id)


def clean_up_task(
    orch: Facade, lead_id: str, merged_head: str | Mapping[str, str]
) -> dict[str, Any]:
    """Clean up a task whose pull request was merged: delete every agent below its lead, the
    deepest first, and the worktrees and branches of all of them, and archive the lead, which
    keeps the chat with its record (ADR 0014). `merged_head` is the merged pull request's
    head commit: work in a branch or worktree of the task that it lacks (commits not in it,
    uncommitted changes) refuses the whole cleanup, as does a queued or running turn, and
    nothing changes then. In a folder of several repositories `merged_head` is that of each
    repository's pull request, by its name; one without must have nothing its base lacks.
    Returns {removed, archived}: the ids deleted, in order, and the
    lead's."""
    by_repo = merged_head if isinstance(merged_head, Mapping) else {}
    for head in by_repo.values() if by_repo else [merged_head]:
        if not isinstance(head, str) or not git.is_commit(head):
            raise OrchestratorError("merged_head is not a full commit id")
    lead = orch.agent(lead_id)
    if not orch.is_lead(lead) or not task_workflow.leads_task(lead) or lead.project is None:
        raise OrchestratorError(f"{lead.id} is not a task: only a task's lead is cleaned up")
    if orch.store.active_runs(lead.id) or orch.store.active_descendants(lead.id):
        raise OrchestratorError(f"{lead.id} or one of its agents has a queued or running turn")
    project = orch.project(lead.project)
    if project.git and by_repo:
        raise OrchestratorError(f"{project.name} is one repository: merged_head is one commit")
    trees = repo_trees.read(orch.store, lead)
    if not project.git and not trees:
        raise OrchestratorError(
            f"{lead.id} works on a copy: it has no pull request to clean up after"
        )
    if unknown := by_repo.keys() - {tree.name for tree in trees}:
        raise OrchestratorError(f"{lead.id} has no repository {', '.join(map(repr, unknown))}")
    if not project.git and not by_repo:
        raise OrchestratorError(
            f"{project.name} holds several repositories: merged_head names the commit merged in"
            " each repository"
        )
    order = task_order(orch, lead)
    # The work of the lead's team started from its branches: without a merged pull request, what
    # the repository's own base has counts.
    bases = {tree.name: tree.base_ref for tree in trees}
    problems = []
    for agent in order:
        if not agent.owns_worktree:
            continue
        if agent.owns_copy:
            try:
                held = _held_in_workspace(orch, project, agent, bases | dict(by_repo))
            except (copies.CopyError, git.GitError, OSError, ValueError) as exc:
                held = [f"work that could not be checked ({exc})"]
            problems += [f"{agent.id} has {each}" for each in held]
            continue
        try:
            commits, changes = git.unsaved_work(project.path, agent.cwd, agent.branch, merged_head)
        except (git.GitError, OSError, ValueError) as exc:
            problems.append(f"{agent.id}'s work could not be checked ({exc})")
            continue
        if commits:
            plural = "commit" if commits == 1 else "commits"
            problems.append(f"{agent.id} has {commits} {plural} not in the merged pull request")
        if changes:
            plural = "change" if changes == 1 else "changes"
            problems.append(f"{agent.id} has {changes} uncommitted {plural} in {agent.cwd}")
    if problems:
        raise OrchestratorError(f"the task was not cleaned up: {'; '.join(problems)}")
    usage.note_merged(orch.store, lead)  # before its workers go, with what they spent
    return {"removed": delete_task(orch, lead, keep_lead=True), "archived": lead.id}


def task_order(orch: Facade, lead: Agent) -> list[Agent]:
    """The lead and every agent below it, in the order to delete them: the deepest first, and
    the owner of a worktree after the agents that work in it."""
    agents = orch.store.list_agents(lead.project)
    depth = {lead.id: 0}
    grew = True
    while grew:  # the agents below the lead, at any depth
        grew = False
        for agent in agents:
            if agent.id not in depth and agent.parent_id in depth:
                depth[agent.id] = depth[agent.parent_id] + 1
                grew = True
    task = [agent for agent in agents if agent.id in depth]

    def place(agent: Agent) -> tuple[int, bool]:
        if not agent.owns_worktree:
            return -depth[agent.id], False
        return -min(depth[other.id] for other in task if other.cwd == agent.cwd), True

    return sorted(task, key=place)


def delete_task(orch: Facade, lead: Agent, keep_lead: bool = False) -> list[str]:
    """Delete the lead and every agent below it, with their worktrees and local branches,
    merged or not: the caller has checked them. With `keep_lead` the lead is archived instead,
    without its worktree and branch. Returns the ids deleted, in order. Refused, with nothing
    changed, while an agent of another task shares one of the worktrees."""
    order = task_order(orch, lead)
    ids = {agent.id for agent in order}
    owned = {agent.cwd for agent in order if agent.owns_worktree}
    sharing = [
        other.id
        for other in orch.store.list_agents(lead.project)
        if other.id not in ids and other.cwd in owned
    ]
    if sharing:
        raise OrchestratorError(
            f"a worktree of {lead.id} is shared with {', '.join(sharing)}; remove those agents first"
        )
    archived = orch.store.archived(lead.project)
    removed: list[str] = []
    for agent in order:
        try:
            if keep_lead and agent.id == lead.id:
                _retire(orch, lead)
                continue
            if agent.id not in archived:
                orch.archive(agent.id, confirm=True)
            orch.remove(agent.id, delete_branch=agent.owns_worktree)
        except OrchestratorError as exc:
            done = f" (removed so far: {', '.join(removed)})" if removed else ""
            raise OrchestratorError(
                f"the cleanup stopped at {agent.id}{done}: {exc}. Running it again completes it"
            ) from None
        removed.append(agent.id)
    return removed


def _retire(orch: Facade, lead: Agent) -> None:
    """Archive the lead of a finished task without its worktree and branch. What could wake it
    ends: its workflow's run and its open questions (a memory card is the owner's to answer
    whenever). A message still brings the chat back, on a new branch from the base."""
    project = orch.project(lead.project)
    with worktrees.lock():  # a turn that starts now waits, and then makes a worktree anew
        if orch.store.active_runs(lead.id):
            raise OrchestratorError(f"{lead.id} has a queued or running turn")
        _stop_dev_servers(orch, lead.id)
        if lead.owns_worktree:
            try:
                worktrees.delete(orch.store, project, lead)
            except (git.GitError, OSError) as exc:
                raise OrchestratorError(str(exc)) from None
        steps.stop_run(orch.store, lead.id)
        asked = [each for each in _open_decisions(orch, lead) if each.kind != memories.KIND]
        decisions.withdraw_all(orch.store, lead.id, CLEANED_UP, keep=memories.KIND)
        if lead.id not in orch.store.archived(lead.project):
            orch.archive(lead.id, confirm=True)
            note = "Cleaned up after the merge: the team, worktrees and branches are removed."
            with orch.store.transaction() as conn:
                record.chat_note(conn, lead.id, note)
    _tell_askers(orch, asked)


UNSAVED_BUDGET = 10.0  # seconds for the git checks of one archived agent


def _again(name: str) -> str:
    return f"then remove the project again ({config.CLI_NAME} project rm {name})"


def remove_project(
    orch: Facade, name: str, confirm: Collection[str] | None = None
) -> dict[str, Any]:
    """Unregister a project and leave nothing of it behind but what its deleted agents had
    spent (spent_removed, for the cost history); its repository and branches are never
    touched.

    Refused while it has agents that are not archived, or archived agents with work that is
    not safe (`unsaved`: commits not merged into the base branch, uncommitted changes); both
    refusals name the commands that clear them. Archived agents need `confirm`: the ids of
    exactly those agents, as ConfirmAgents named them (else, or when they changed since, it
    is raised again): they are deleted as `remove` deletes one (record, conversation,
    worktree), their branches kept. Then the project's board items (with their history,
    sources and links), all its decisions, open and closed, and all its messages are deleted,
    and its settings, its budget and its empty worktrees folder go with the registration. Not
    one transaction:
    a failure on the way says what is done and that running it again completes it. Returns
    {removed, agents, branches, board_items, decisions, messages}: the agents deleted, the
    branches kept, the item, decision and message ids deleted."""
    if isinstance(confirm, (bool, str)):
        raise OrchestratorError("confirm with the ids of the archived agents to delete")
    project = orch.project(name)
    cli = config.CLI_NAME
    agents = orch.store.list_agents(project.name)
    marks = orch.store.archived(project.name)
    active = [agent.id for agent in agents if agent.id not in marks]
    if active:
        commands = "; ".join(f"{cli} archive {agent_id}" for agent_id in active)
        raise OrchestratorError(
            f"project '{project.name}' has agents that are not archived: {', '.join(active)}."
            f" Archive them first ({commands}), {_again(project.name)}"
        )
    held = {}
    for agent in agents:
        if unsaved := orch.unsaved(agent, time.monotonic() + UNSAVED_BUDGET):
            held[agent.id] = unsaved
    if held:
        reasons = "; ".join(f"{agent_id} has {why}" for agent_id, why in held.items())
        commands = "; ".join(f"{cli} rm {agent_id}" for agent_id in held)
        raise OrchestratorError(
            f"archived agents of project '{project.name}' hold work that is not safe: {reasons}."
            " Merge or commit it, or delete those agents by hand, which loses their"
            f" uncommitted changes and keeps their branches ({commands}), {_again(project.name)}"
        )
    kept = {agent.branch for agent in agents if agent.owns_worktree and agent.branch}
    for tree in chain.from_iterable(repo_trees.of_project(orch.store, project.name).values()):
        try:
            changed = repo_trees.touched(tree)
        except git.GitError:
            changed = True
        if changed:
            kept.add(f"{tree.branch} in {tree.name}")
    branches = sorted(kept)
    ids = [agent.id for agent in agents]
    if ids and set(confirm or ()) != set(ids):
        changed = " (they changed since the confirmation asked)" if confirm is not None else ""
        raise ConfirmAgents(
            f"project '{project.name}' has {len(ids)} archived"
            f" agent{'' if len(ids) == 1 else 's'} ({', '.join(ids)}){changed}."
            " Removing the project deletes them for good: records, conversations and"
            " worktrees (their work is merged and committed)"
            + (f". Their branches are kept: {', '.join(branches)}" if branches else ""),
            ids,
        )
    removed: list[str] = []
    try:
        # An agent sharing a worktree first: its owner's removal is refused while it is there.
        for agent in sorted(agents, key=lambda agent: agent.owns_worktree):
            orch.remove(agent.id)
            removed.append(agent.id)
        items = board.delete_project(orch.store, project.name)
        deleted = decisions.delete_project(orch.store, project.name)
        sent = messages.delete_project(orch.store, project.name)
        orch.store.delete_project(project.name)  # with its settings and budget
    except Exception as exc:
        done = f"agents deleted so far: {', '.join(removed)}" if removed else "no agent deleted"
        reason = exc.args[0] if isinstance(exc, OrchestratorError) and exc.args else repr(exc)
        raise OrchestratorError(
            f"removing project '{project.name}' stopped part way ({done}): {reason}. The project"
            f" is still registered: running the removal again completes it"
            f" ({cli} project rm {project.name})"
        ) from exc
    with contextlib.suppress(OSError):  # the folder of its worktrees, if nothing is left in it
        config.worktrees_dir(project.name).rmdir()
    with contextlib.suppress(OSError):
        config.snapshots_dir(project.name).rmdir()
    diagram_views.forget_map(project)
    return {
        "removed": project.name,
        "agents": removed,
        "branches": branches,
        "board_items": items,
        "decisions": deleted,
        "messages": sent,
    }
