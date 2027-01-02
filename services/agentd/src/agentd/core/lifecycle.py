"""The end of a run: the steps that follow a turn, in their order, in one place.

Two entry points, because one step must come before the run is stored as ended and the
others after it:

- `turn_done`, for a turn that succeeded (not a compaction), called by its runner BEFORE it
  stores the run as done, while the turn still holds the agent, so no queued run can take
  the turn first: the automatic compaction check (compaction.auto_compact). A turn that
  failed or was stopped never gets here, nor does a compaction.
- `run_ended`, AFTER a run has ended (done, failed, stopped or skipped) or was deleted
  without a turn, from every path that ends one: its runner (always, however the turn
  ended), Store.reconcile (`on_run_end`: a runner that died, or one that died before it
  got here) and the facade (a stop, a withdrawal). In order:
  1. only from the runner of a compaction (`compaction`): the note that its outcome pauses
     automatic compaction (compaction.compaction_ended);
  2. the rest of the chat's record: a message whose turn never began, an answer that was not
     recorded, why the run failed (record.run_ended; doing it twice changes nothing);
  3. a line in the project's daily memory log for a run that ended done (memories.log_run,
     once per run);
  4. for a curator's run that ended done, a memory card for each candidate of its report,
     for the agent that started it (memories.propose_curated, once per run), before that
     agent hears the run ended;
  5. the owner's corrections in the messages the run took, kept, and a memory card for one
     that came a second time (corrections.suggest, once per message);
  6. the notifications (notify.run_ended): give back what a notification turn that did not
     succeed claimed, check the agent itself when due, then its parents and further up, and
     mark the run checked;
  7. in a chat on Auto whose lead's pick turn is over, the start of the picked workflow's run
     (auto_pick.run_ended);
  8. in a chat that runs a workflow with steps, the next move of its run (steps.run_ended):
     after the notifications, so that a sub-agent's result has reached the lead first;
  9. in a chat at rest that runs no workflow (any more), the checks of what *done* means in its
     automation profile (done_means.rested), then its Git steps (git_steps.turn_done); neither
     while a merge is unfinished in its worktree (unfinished.holds);
  10. the mark that the run's runner set as it started (Store.mark_settling) comes off: what
      follows is under way now, and until then the chat works (chats.py);
  11. the desktop notification (desktop.turn_ended).
  A step that fails is printed and the next still runs: run_ended never raises.

A runner that is killed outright runs neither; the reconcile of some later process finds the
run and calls `run_ended`. No module here imports the service: a runner process uses this
without the facade, with `attach` in place of what Orchestrator(store) sets up.
"""

from __future__ import annotations

import sys

from .. import desktop, done_rounds, notify, record
from ..models import Run
from ..store import Store, pid_alive
from . import (
    auto_pick,
    compaction,
    corrections,
    done_means,
    git_steps,
    launcher,
    memories,
    steps,
    unfinished,
)
from .compaction import Launch


def turn_done(store: Store, run_id: int, launch: Launch) -> Run | None:
    """Before a succeeded turn is stored as done: queue (and launch) the automatic
    compaction that is due, if any (compaction.auto_compact, which may raise)."""
    return compaction.auto_compact(store, run_id, launch)


def run_ended(
    store: Store,
    run_id: int,
    agent_id: str,
    launch: Launch,
    recheck: bool = False,
    compacted: bool = False,
) -> None:
    """After a run has ended (or was deleted): the steps in the module doc. `recheck` as in
    notify.run_ended; `compacted`: the run is a compaction and this is its runner. Never
    raises."""
    if compacted:
        try:
            compaction.compaction_ended(store, run_id)
        except Exception as exc:
            print(f"checking the compaction's outcome failed: {exc!r}", file=sys.stderr)
    try:
        record.run_ended(store, run_id)
    except Exception as exc:
        print(f"completing the chat's record failed: {exc!r}", file=sys.stderr)
    try:
        memories.log_run(store, run_id, agent_id)
    except Exception as exc:
        print(f"writing the memory log failed: {exc!r}", file=sys.stderr)
    try:
        memories.propose_curated(store, run_id, agent_id)
    except Exception as exc:
        print(f"proposing the curator's memory failed: {exc!r}", file=sys.stderr)
    try:
        corrections.suggest(store, run_id)
    except Exception as exc:
        print(f"keeping the owner's corrections failed: {exc!r}", file=sys.stderr)
    try:
        notify.run_ended(store, run_id, agent_id, launch, recheck)
    except Exception as exc:
        print(f"notifying the parents of {agent_id} failed: {exc!r}", file=sys.stderr)
    try:
        auto_pick.run_ended(store, agent_id, launch)
    except Exception as exc:
        print(f"starting the workflow {agent_id} picked failed: {exc!r}", file=sys.stderr)
    try:
        steps.run_ended(store, agent_id, launch)
    except Exception as exc:
        print(f"moving the workflow of {agent_id} on failed: {exc!r}", file=sys.stderr)
    if not compacted:
        came_to_rest(store, agent_id, launch)
    try:
        store.mark_settling(run_id, False)
    except Exception as exc:
        print(f"settling run {run_id} failed: {exc!r}", file=sys.stderr)
    desktop.turn_ended(store, run_id, agent_id)  # never raises


def came_to_rest(store: Store, agent_id: str, launch: Launch) -> None:
    """In the agent's chat, when it is at rest and runs no workflow: check whether its work is
    done, and once it is take the Git steps. Never raises."""
    lead = None
    try:
        lead = steps.at_rest(store, agent_id)
        if lead and unfinished.holds(store, lead):
            return
        if lead and done_means.rested(store, lead, launch):
            git_steps.turn_done(store, lead)
    except Exception as exc:
        print(f"what follows a turn of {agent_id} failed: {exc!r}", file=sys.stderr)
        if lead:
            git_steps.failed(store, lead, exc)


def answered(store: Store, chat_id: str, launch: Launch) -> None:
    """After the owner's answer about the chat's work that started no turn (done_means.prepare):
    move the chat on. Never raises."""
    steps.answered(store, chat_id, launch)
    came_to_rest(store, chat_id, launch)


def resume_checks(store: Store, launch: Launch) -> None:
    """Take up the checks that a crash or a sleep left, in every chat (the chat list calls it).
    Those of a workflow's step are core/steps.resume's. Never raises."""
    for found in done_rounds.unsettled(store):
        if found.step_run is None and not pid_alive(found.pid):
            came_to_rest(store, found.chat_id, launch)


def launch_for(store: Store) -> Launch:
    """How a process without the facade starts a runner (launcher.launch, looked up at each
    call, as the facade's _launch does)."""
    return lambda run: launcher.launch(store, run)


def attach(store: Store) -> Launch:
    """Set up a store for a process without the facade (a runner) as Orchestrator(store)
    does: the runs its reconcile ends go through run_ended. Returns the launch to use."""
    launch = launch_for(store)
    store.on_run_end = lambda run_id, agent_id, recheck: run_ended(
        store, run_id, agent_id, launch, recheck
    )
    return launch
