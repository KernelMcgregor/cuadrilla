"""The parallel steps of a workflow (docs/workflows.md#parallel-steps): their agents and
worktrees, and how their work joins the chat's. When they start and what follows them is
core/steps.py's.

Each step of a block has an agent of its own below the chat's lead, on a branch and worktree
that start from the chat's worktree (task_workflow.shared_worktree), or, before the chat has one,
from its base branch. It is no lead, but with `sub_agents` it starts agents of its own, in its
worktree or on branches from it (task_workflow.team_head). Joining merges the steps' branches,
in the workflow's order, into the chat's worktree; when the chat had none, the first of them is
the chat's from then on. The other agents are archived then, and the agents the steps' agents
started, so that the chat keeps one worktree; their branches stay until the chat is deleted.

In a folder without Git (core/folders.py) each step's agent has a copy of the chat's copy, the
lead's, made first when the block is the chat's first step, and joining merges each copy into the
lead's (copies.join).
"""

from __future__ import annotations

import uuid
from pathlib import Path

from .. import branch_names, config, copies, git, record, repo_trees, step_runs, task_workflow
from ..models import Agent
from ..step_runs import StepRun, WorkflowRun
from ..store import ARCHIVE_AUTO, Store
from . import access, folders

ID_DRAWS = 64  # tries at a free `<step>-<4 hex>` agent id


class JoinError(Exception):
    """The steps' work cannot be joined; the message says why."""


def chat_tree(store: Store, lead: Agent) -> Agent | None:
    """The agent whose worktree is the chat's; None: it has none yet."""
    project = store.get_project(lead.project) if lead.project else None
    return task_workflow.shared_worktree(store, lead, project.path if project else None)


def agents(
    store: Store, run: WorkflowRun, block: StepRun, lead: Agent
) -> tuple[list[tuple[str, Agent]], Agent | None]:
    """The agents of the block's steps, each (step id, agent), not stored yet, and the one whose
    worktree is the chat's (None: it has none). The caller holds branch_names.lock until they
    are stored."""
    project = store.get_project(lead.project) if lead.project else None
    assert project is not None  # a chat has a project
    host = chat_tree(store, lead)
    base = host.branch if host else lead.base_ref or project.base_branch
    if not project.git:  # a copy of the lead's copy (dispatch.create_agent)
        host, base = lead, lead.id
    chat = task_workflow.chat_lead(store, lead.id)
    prefix = branch_names.prefix_of(store, project)
    names = None
    if chat and chat.title is not None:
        names = branch_names.Names(store, project, chat)
    found = []
    for step in run.definition_of(block)["parallel"]["steps"]:
        agent_id = _free_id(store, step["id"][:32].rstrip("-"))
        tree = names.of_agent(lead, step["id"]) if names else agent_id
        found.append(
            (
                step["id"],
                Agent(
                    id=agent_id,
                    project=project.name,
                    parent_id=lead.id,
                    name=step["id"],
                    role=task_workflow.step_role(step["id"]),
                    provider=run.provider,
                    cwd=str(config.worktrees_dir(project.name) / tree),
                    branch=prefix + tree if project.git else "",
                    base_ref=base,
                    permission=lead.permission,
                ),
            )
        )
    return found, host


def prepare(store: Store, lead: Agent) -> None:
    """In a folder without Git, make the lead's copy, which its steps start from, before a turn
    of the lead has (a block that is the first step). Raises JoinError."""
    project = store.get_project(lead.project) if lead.project else None
    if project is None or project.git:
        return
    if copies.of(project.name, lead.id, lead.cwd).made:
        return
    try:
        notes = folders.make_copy(store, lead, project)
    except (copies.CopyError, OSError) as exc:
        raise JoinError(f"the chat's copy could not be made: {exc}") from None
    with store.connection() as conn:
        for note in notes:
            record.chat_note(conn, lead.id, note)


def _free_id(store: Store, name: str) -> str:
    for _ in range(ID_DRAWS):
        agent_id = f"{name}-{uuid.uuid4().hex[:4]}"
        if store.get_agent(agent_id) is None:
            return agent_id
    raise JoinError(f"no free agent id for '{name}'")


def uncommitted(store: Store, agent: Agent) -> int:
    """How many files the agent's worktree has that are not committed, or those of its workspace
    in a folder of several repositories; 0 before it exists. A copy has no commits. Raises
    git.GitError."""
    if not Path(agent.cwd).is_dir():
        return 0
    if agent.owns_copy:
        trees = [tree.path for tree in repo_trees.read(store, agent) if tree.path.is_dir()]
        return sum(len(git.status_paths(path, git.view_env(path))) for path in trees)
    return len(git.status_paths(agent.cwd, git.view_env(agent.cwd)))


def join(store: Store, run: WorkflowRun, block: StepRun, taken: list[StepRun]) -> None:
    """Merge the work of the steps `taken` into the chat's worktree and record whose it is.
    Merging again what is merged already changes nothing. Raises JoinError."""
    found = [agent for row in taken if (agent := store.get_agent(row.agent_id or ""))]
    into = store.get_agent(block.agent_id) if block.agent_id else None
    into = into or found[0]
    if into.owns_copy:
        join_workspaces(store, into, found)
        repo_trees.measure(store, repo_trees.read(store, into))
        step_runs.joined(store, block, into.id)
        return
    for agent in found:
        if agent.id == into.id:
            continue
        try:
            files = git.merge(
                into.cwd, agent.branch or "", f"Merge {agent.name} into {into.branch}"
            )
        except (git.GitError, OSError) as exc:
            raise JoinError(f"`{agent.name}` could not be joined: {exc}") from None
        if files:
            raise JoinError(
                f"`{agent.name}` conflicts with the work before it in {_shown(files)}: merge"
                f" {agent.branch} by hand in {into.cwd}"
            )
    step_runs.joined(store, block, into.id)


def join_workspaces(store: Store, lead: Agent, found: list[Agent]) -> None:
    """Merge the copies of the agents `found` into the lead's, and in a folder of several
    repositories their branches in each first. What joined before a conflict stays, and joining
    again goes on from there. Raises JoinError."""
    into = {tree.name: tree for tree in repo_trees.read(store, lead)}
    for agent in found:
        for tree in repo_trees.read(store, agent):
            try:
                if not repo_trees.touched(tree):
                    continue
                if tree.name not in into:  # cloned in since the chat's last turn
                    raise JoinError(
                        f"`{agent.name}` changed {tree.name}, which the chat has no worktree of"
                        " yet: send the chat a message first"
                    )
                ours = into[tree.name]
                message = f"Merge {agent.name} into {ours.branch}"
                files = git.merge(ours.path, tree.branch, message)
            except (git.GitError, OSError) as exc:
                raise JoinError(f"`{agent.name}` could not be joined: {exc}") from None
            if files:
                shown = _shown([f"{tree.name}/{file}" for file in files])
                raise JoinError(
                    f"`{agent.name}` conflicts with the work before it in {shown}: merge"
                    f" {tree.branch} by hand in {ours.path}"
                )
    _join_copies(store, lead, found)


def _join_copies(store: Store, lead: Agent, found: list[Agent]) -> None:
    """Merge the copies of the agents `found` into the lead's. Raises JoinError."""
    project = store.get_project(lead.project or "")
    assert project is not None
    chat = copies.of(project.name, lead.id, lead.cwd)
    for agent in found:
        other = copies.of(project.name, agent.id, agent.cwd)
        try:
            if not other.made:
                continue  # it changed nothing
            files = copies.join(chat, other, agent.name)
        except (copies.CopyError, git.GitError, OSError) as exc:
            raise JoinError(f"`{agent.name}` could not be joined: {exc}") from None
        if files:
            raise JoinError(
                f"`{agent.name}` conflicts with the work before it in {_shown(files)}: both"
                f" sides are marked in the chat's copy, {lead.cwd}; keep what is right there"
            )


def _shown(files: list[str]) -> str:
    return ", ".join(files[:5]) + (f" and {len(files) - 5} more" if files[5:] else "")


def retire(store: Store, run: WorkflowRun) -> None:
    """Archive the idle agents of the run's parallel steps and the agents they started, but the
    one whose worktree the chat works in: it is always the first one that is not archived
    (task_workflow)."""
    rows = step_runs.steps_of(store, run.id)
    kept = {row.agent_id for row in rows if row.block is None}
    gone = store.archived()
    parallel = {row.agent_id for row in rows if row.block is not None and row.agent_id}
    agents = store.list_agents()
    started = {below for step in parallel for below in access.descendants(agents, step)}
    for agent_id in sorted((parallel | started) - kept - set(gone)):
        if store.get_agent(agent_id) is not None:
            store.archive(agent_id, ARCHIVE_AUTO)
