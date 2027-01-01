"""The Git steps cuadrilla takes in a chat, as its automation profile says (automation.py,
ADR 0026): the same whatever program ran the agents, since none of them takes these itself.

- **Commit.** With `commit: step`, what a step of a workflow left uncommitted in the chat's
  worktree is committed once the step is done, before the next one starts (`step_done`); outside
  a running workflow, once the chat is at rest after a turn that succeeded (`turn_done`). Both
  only once the work is done (core/done_means.py). The
  message says which step, or what the owner asked for. With `commit: you` nothing is, and the
  agents are told so (task_workflow.OWNER_COMMITS). Never in the owner's checkout: a chat without
  a worktree has changed nothing.
- **Push, pull request, merge** may take minutes, so they run in a process of their own
  (core/git_deliver.py), started here when the profile asks for one of them.

The profile is the one the step started with: the runner keeps it on the turn (`note`). Every step
taken is a line in the chat, and one that fails an error there with what to do; none stops the
chat.
"""

from __future__ import annotations

import json
import sys
from collections.abc import Iterator
from typing import Any

from .. import (
    automation,
    commit_guard,
    copies,
    done_rounds,
    git,
    record,
    repo_trees,
    step_runs,
    task_workflow,
)
from ..models import MESSAGE, Agent, RunStatus
from ..redact import redact
from ..step_runs import StepRun, WorkflowRun
from ..store import Store
from ..textfmt import fit_line
from . import launcher, step_parallel

PUSH, DONE = "push", "done"  # what the process is to do: only push, or all of it
TASKS = ".agents/tasks"  # the task folder, which is no part of the work
AGAIN = "It is tried again when the chat's next turn ends."


def note(store: Store, run_id: int, agent: Agent) -> None:
    """As a turn of a chat's lead starts: keep the profile that holds for it."""
    lead = task_workflow.chat_lead(store, agent.id)
    if lead and lead.id == agent.id:
        profile = automation.resolve(store, agent.project, agent.id)
        store.set_run_profile(run_id, profile.kept())


def tree_of(store: Store, lead: Agent) -> Agent | None:
    """The agent whose worktree has the chat's work; None: it has none yet."""
    return step_parallel.chat_tree(store, lead) or (lead if lead.owns_worktree else None)


def _now(store: Store, lead: Agent) -> dict[str, Any]:
    return automation.resolve(store, lead.project, lead.id).kept()


def at_start(store: Store, lead: Agent, run_id: int | None) -> dict[str, Any]:
    """The profile the turn started with, or, not recorded, as it is now."""
    kept = store.meta(run_id).profile if run_id is not None else None
    return json.loads(kept) if kept else _now(store, lead)


def step_done(store: Store, run: WorkflowRun, step: StepRun, lead: Agent) -> None:
    """After a step of the chat's workflow is done, for the one who ended it: commit what it
    left, and push when every commit is pushed. Never raises."""
    try:
        turns = step_runs.turns(store, lead.id, step) if "agent" in run.definition_of(step) else []
        profile = at_start(store, lead, turns[-1].id if turns else None)
        read_only = step.tree is not None
        if profile[automation.COMMIT] == "step" and not read_only:
            title = lead.title or lead.name
            room = commit_guard.SUBJECT - len(step.step) - 3
            _commit(store, lead, f"{fit_line(title, max(20, room))} ({step.step})")
        if profile[automation.PUSH] == "commit" and not run.trial:
            _deliver(store, lead, PUSH, profile)
    except Exception as exc:
        failed(store, lead, exc)


def run_done(store: Store, run: WorkflowRun, lead: Agent) -> None:
    """After the end of the chat's workflow, a step of its own: what is left of the push, the
    pull request and the merge. Never raises."""
    try:
        if not run.trial:
            _deliver(store, lead, DONE, _now(store, lead))
    except Exception as exc:
        failed(store, lead, exc)


def turn_done(store: Store, lead: Agent) -> None:
    """In a chat at rest that runs no workflow (steps.at_rest): the Git steps, once its lead's
    last turn succeeded. Never raises."""
    try:
        _turn_done(store, lead)
    except Exception as exc:
        failed(store, lead, exc)


def failed(store: Store, lead: Agent, exc: Exception) -> None:
    """Something nobody foresaw: an error in the chat too, not only in a log."""
    print(f"the Git steps of {lead.id} failed: {exc!r}", file=sys.stderr)
    try:
        why = fit_line(str(exc) or type(exc).__name__, 400).rstrip(".")
        tell(store, lead, f"the Git steps stopped: {why}. {AGAIN}", failed=True)
    except Exception as again:  # the database itself
        print(f"and the chat could not be told: {again!r}", file=sys.stderr)


def _turn_done(store: Store, lead: Agent) -> None:
    turns = [run for run in store.runs_of(lead.id) if store.meta(run.id).kind != "compact"]
    if not turns or turns[-1].status is not RunStatus.DONE:
        return
    latest = step_runs.latest(store, lead.id)
    if latest and latest.trial:
        return
    profile = at_start(store, lead, turns[-1].id)
    if profile[automation.COMMIT] == "step":
        _commit(store, lead, drafted(store, lead))
    _deliver(store, lead, DONE, profile)


def drafted(store: Store, lead: Agent) -> str:
    """The message of a commit outside a workflow's steps: the first line of what the owner last
    asked for, else the chat's title."""
    asked = next(
        (
            run.prompt
            for run in reversed(store.runs_of(lead.id))
            if (meta := store.meta(run.id)).kind == MESSAGE
            and not meta.sender
            and not _own(store, run.id)
        ),
        "",
    )
    first = next((line for line in asked.splitlines() if line.strip()), "")
    return fit_line(redact(first) or lead.title or lead.name, commit_guard.SUBJECT)


def _own(store: Store, run_id: int) -> bool:
    """Whether cuadrilla queued the run itself, such as a failed check given back."""
    with store.connection() as conn:
        return step_runs.is_own(conn, run_id) or done_rounds.is_own(conn, run_id)


def _places(store: Store, lead: Agent, owner: Agent) -> Iterator[tuple[str, str, str]]:
    """The worktrees of the chat's work: each with its branch, and where it is in words."""
    project = store.get_project(lead.project) if lead.project else None
    if project and project.git:
        if owner.branch:
            yield owner.cwd, owner.branch, ""
        return
    for tree in repo_trees.read(store, owner):
        yield str(tree.path), tree.branch, f" in {tree.name}"


def _commit(store: Store, lead: Agent, message: str) -> None:
    owner = tree_of(store, lead)
    if owner is None:
        return
    for path, branch, where in _places(store, lead, owner):
        try:
            made = git.commit_all(path, branch, message, (TASKS,), copies.SECRETS)
        except (git.GitError, OSError) as exc:
            tell(
                store,
                lead,
                f"the work on `{branch}`{where} could not be committed: {fit_line(str(exc), 400)}."
                f" It is still in the worktree: solve that, or ask for it here. {AGAIN}",
                failed=True,
            )
            continue
        if made:
            head, count, left = made
            files = "1 file" if count == 1 else f"{count} files"
            tell(store, lead, f"Committed {files} on `{branch}`{where} ({head[:12]}): {message}")
            if left:
                names = ", ".join(f"`{name}`" for name in left[:5])
                tell(store, lead, f"Left {names} out of the commit: it may hold a secret.")


def tell(store: Store, lead: Agent, text: str, failed: bool = False) -> None:
    """A line in the chat: a step taken, or an error."""
    with store.connection() as conn:
        (record.chat_error if failed else record.chat_note)(conn, lead.id, text)


def _deliver(store: Store, lead: Agent, mode: str, profile: dict[str, Any]) -> None:
    """Start the process that takes the other steps, when the profile asks for one of them."""
    opens = profile[automation.PULL_REQUEST] != "you" or profile[automation.MERGE] == "listed"
    pushes = profile[automation.PUSH] == "commit"
    if not pushes and (mode == PUSH or not opens or not task_workflow.profile_opens(store, lead)):
        return
    owner = tree_of(store, lead)
    if owner is None:
        return
    # With no remote only a merge is left to do.
    merges = mode == DONE and profile[automation.MERGE] == "listed"
    if merges or any(_has_remote(path) for path, _, _ in _places(store, lead, owner)):
        launcher.launch_deliver(lead.id, mode, json.dumps(profile))


def _has_remote(path: str) -> bool:
    try:
        return git.remote_of(path) is not None
    except git.GitError:
        return True  # several, and which is not known: the process says so
