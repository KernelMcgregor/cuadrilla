"""When a chat's work is done (automation.DONE_MEANS; ADR 0026#done-means-675): what to check once
its lead's turn has ended, and what follows. The checks themselves run in a process of their own
(core/done_check.py); the record is done_rounds.py's.

`settled` is asked after a turn that succeeded, by an agent step of a workflow before it is done
(core/steps.py), and outside a running workflow before the Git steps (`rested`). It says yes at
once when the work is as it was at the last check that passed, or changed nothing at all. Else it
starts the checks, and the process asks again when they have ended:

- **Passed:** the step is done.
- **Failed:** the failure is the lead's next turn, until the profile's `tries` are used up. Then
  the owner is asked, with a decision of kind KIND.
- **Something could not be finished** (the review's turn failed, say): the owner is asked at once,
  since no agent can solve it.
- **The owner's OK** (`owner`) is asked for last, once the rest has passed.

A check that nothing here can make (the project names no `checks`, it has no dev server) holds
nobody up: the chat says so once, and the check stays unproven for a merge (core/git_deliver.py).

The checks are the profile's as the step (outside one, the turn) started; a workflow's step adds
to them or leaves some out (`done_means`). Not checked: a read-only step, and each parallel step
by itself, whose joined work the next step that is checked answers for.

With Claude Code the project's commands also run in a Stop hook (core/done_stop.py), which gives
a failure back in the same turn. What it found is not run again after the turn.

A turn of another agent of the chat, that the owner wrote to, say, changes the work with no turn of
the lead's: the round after the lead's last turn is then checked again.

The tries count from the owner's last word: a message of theirs starts them anew, and takes back
what was asked. The same work is then asked about again, not checked again.
"""

from __future__ import annotations

import contextlib
import json
import os
import signal
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .. import (
    automation,
    config,
    copies,
    decisions,
    done_rounds,
    git,
    record,
    repo_trees,
    step_runs,
    task_workflow,
    workflow_picks,
)
from ..done_rounds import Round
from ..models import Agent, RunStatus
from ..redact import redact
from ..step_runs import StepRun
from ..store import Store, pid_alive
from ..textfmt import fit_line
from . import access, git_steps, launcher
from .compaction import Launch

KIND = "done"  # the decisions that ask the owner (decisions.py)
COMMANDS = ("tests", "lint", "types", "build")  # of *done means*: the project's `checks`
REVIEW, PREVIEW, OWNER = "review", "preview", "owner"
OK, GO_ON = "It is done", "Go on anyway"
MORE, AGAIN = "Let it try again", "Check again"
STOP = "Stop the workflow"
QUESTION_CHARS = 480  # decisions.QUESTION_CHARS is the most
STARTS = 3  # of one round's process, when it dies before it ends
TAIL = 2000  # characters of a failed command's output that the lead is given


@dataclass(frozen=True)
class Asked:
    """What *done* means for a turn's work."""

    names: list[str]  # of automation.CHECKS
    tries: int
    step: StepRun | None  # the workflow's; None outside a running workflow


def names_of(profile: dict[str, Any], step: dict[str, Any] | None = None) -> list[str]:
    """The checks of a kept profile (automation.Profile.kept), as the workflow's `step` changes
    them."""
    changed = (step or {}).get("done_means") or {}
    wanted = {*profile[automation.DONE_MEANS], *changed.get("add", [])}
    return [
        name for name in automation.CHECKS if name in wanted and name not in changed.get("skip", [])
    ]


def asked(store: Store, lead: Agent, run_id: int) -> Asked | None:
    """What *done* means for the lead's turn `run_id`; None: nothing is checked after it."""
    if workflow_picks.picking(store, lead.id):
        return None
    run = step_runs.latest(store, lead.id)
    if run is None or run.status != step_runs.RUNNING:
        if run is not None and run.trial:
            return None
        profile = git_steps.at_start(store, lead, run_id)
        return Asked(names_of(profile), profile[automation.TRIES], None)
    step = step_runs.current(store, run.id)
    if step is None or run.is_end(step) or step.tree is not None:
        return None
    definition = run.definition_of(step)
    if "agent" not in definition or definition["agent"].get("read_only"):
        return None
    turns = step_runs.turns(store, lead.id, step)
    profile = git_steps.at_start(store, lead, turns[0].id if turns else run_id)
    return Asked(names_of(profile, definition), profile[automation.TRIES], step)


def work_of(store: Store, lead: Agent, owner: Agent) -> str | None:
    """The chat's work as it is, in the worktree of `owner`, as one text: the same for the same
    files, committed or not. None: it changed nothing. Raises GitError and CopyError."""
    project = store.get_project(lead.project) if lead.project else None
    if project is None or not Path(owner.cwd).is_dir():
        return None
    parts: dict[str, str] = {}
    if project.git:
        tree = _tree(owner.cwd)
        if tree != _base_tree(owner.cwd, lead.base_ref or project.base_branch):
            parts[""] = tree
    else:
        copy = copies.of(project.name, owner.id, owner.cwd)
        if copy.made and copies.changed(copy):
            parts["."] = copies.fingerprint(copy)
        for each in repo_trees.read(store, owner):
            if repo_trees.touched(each):
                parts[each.name] = _tree(each.path)
    return json.dumps(parts, sort_keys=True) if parts else None


def _tree(path: str | Path) -> str:
    return git.work_tree_id(path, (git_steps.TASKS,), copies.SECRETS)


def _base_tree(path: str, branch: str) -> str | None:
    env = git.view_env(path)
    tip = git.resolve_commit(path, branch, env)
    base = git.merge_base(path, tip, env) if tip else None
    if base is None:
        return None
    return git.git(path, "rev-parse", f"{base}^{{tree}}", timeout=git.CHECK_TIMEOUT)


# -- after a turn ---------------------------------------------------------------------------


def rested(store: Store, lead: Agent, launch: Launch) -> bool:
    """In a chat at rest that runs no workflow (steps.at_rest): whether the Git steps may be
    taken. No while its work is checked, went back to the lead or waits on the owner."""
    turns = [run for run in store.runs_of(lead.id) if store.meta(run.id).kind != "compact"]
    if not turns or turns[-1].status is not RunStatus.DONE:
        return True  # nothing to judge; git_steps.turn_done takes no step either
    return settled(store, lead, turns[-1].id, launch)


def settled(store: Store, lead: Agent, run_id: int, launch: Launch) -> bool:
    """Whether the work after the lead's turn `run_id` is done (module doc); moves it on when it
    is not. No for an archived chat, which nothing goes on in."""
    if lead.id in store.archived():
        return False
    found = done_rounds.of_turn(store, lead.id, run_id)
    if found is None:
        found = _begin(store, lead, run_id)
        if found is None:
            return True
    elif found.status == done_rounds.RUNNING:
        if pid_alive(found.pid):
            return False
        if found.starts >= STARTS:  # the machine ends it, say: not for ever
            note = f"The checks were started {found.starts} times and never ended"
            done_rounds.end(store, found.id, done_rounds.ERROR, note, found.checks)
        elif done_rounds.take_over(store, found, os.getpid()):
            _start(store, found)
            return False
        found = done_rounds.get(store, found.id) or found
    elif found.status == done_rounds.ASKED and _taken_back(store, found):
        with store.transaction() as conn:
            done_rounds.move(conn, found, done_rounds.ENDED)
        found = done_rounds.get(store, found.id) or found
    elif found.status == done_rounds.WITHDRAWN or (
        found.done and found.step_run is None and _team_worked(store, lead, found)
    ):
        found = _again(store, lead, found)
        if found is None:
            return True
    if found.done:
        return True
    if found.status == done_rounds.ENDED:
        _follow(store, lead, found, launch)
    return False


def _taken_back(store: Store, found: Round) -> bool:
    """Whether the question of the round is gone without an answer, and the round not told."""
    question = decisions.get(store, found.decision) if found.decision else None
    return question is None or question.state == decisions.WITHDRAWN


def _team_worked(store: Store, lead: Agent, found: Round) -> bool:
    """Whether a turn of an agent below the lead ended since the round did."""
    below = access.descendants(store.list_agents(lead.project), lead.id)
    since = found.ended_at or found.started_at
    return any(
        run.ended_at is not None and run.ended_at >= since
        for agent_id in below
        for run in store.runs_of(agent_id)
    )


def _again(store: Store, lead: Agent, found: Round) -> Round | None:
    """The round, once more, after a turn that was not the lead's: its checks run again when the
    work changed, else it stands as it was, and what it asked is asked again. None: the work is
    gone, so there is nothing to check."""
    owner = git_steps.tree_of(store, lead)
    work = work_of(store, lead, owner) if owner else None
    values: dict[str, Any] = {"decision": None}
    if work == found.work:
        if found.done:
            return found
        status = done_rounds.ENDED
    elif work is None:
        return None
    else:
        status = done_rounds.RUNNING
        values |= {"work": work, "outcome": None, "note": None, "checks": [], "attempt": 1}
        values |= {"starts": 1, "ended_at": None, "tried_at": None, "pid": os.getpid()}
    with store.transaction() as conn:
        moved = done_rounds.move(conn, found, status, **values)
    found = done_rounds.get(store, found.id) or found
    if moved and status == done_rounds.RUNNING:
        _start(store, found)
    return found


def stop(store: Store, chat_id: str) -> None:
    """The owner stopped the chat: the checks of its work end, with what they run, and nothing
    follows. Its next turn is checked again."""
    for found in done_rounds.unsettled(store):
        if found.chat_id != chat_id or found.status != done_rounds.RUNNING:
            continue
        run = store.get_run(found.review_run) if found.review_run else None
        if not done_rounds.end(store, found.id, done_rounds.MOVED, None, []):
            continue
        if found.pid and found.pid != os.getpid():
            with contextlib.suppress(ProcessLookupError, PermissionError):
                os.kill(found.pid, signal.SIGTERM)
        if run and run.status.active:
            launcher.stop_soon(store, run.agent_id)


def _begin(store: Store, lead: Agent, run_id: int) -> Round | None:
    """Start the checks of the turn's work; None: there is nothing to check."""
    what = asked(store, lead, run_id)
    owner = git_steps.tree_of(store, lead)
    if what is None or not what.names or owner is None:
        return None
    work = work_of(store, lead, owner)
    if work is None:
        return None
    before = done_rounds.of_chat(store, lead.id)
    judged = [each for each in before if each.by == done_rounds.TURN]
    last = judged[-1] if judged else None
    if last and last.work == work and last.done:
        return None
    step_run = what.step.id if what.step else None
    found = done_rounds.begin(
        store,
        lead.id,
        run_id,
        done_rounds.TURN,
        what.names,
        work,
        attempt=attempt(store, before, what, run_id),
        tries=what.tries,
        step_run=step_run,
        pid=os.getpid(),
    )
    if found is None:  # another process was quicker
        return done_rounds.of_turn(store, lead.id, run_id)
    if (
        last
        and last.work == work
        and last.status == done_rounds.WITHDRAWN
        and last.step_run == step_run
        and last.outcome
    ):
        # The owner wrote instead of answering, and nothing changed: the question again.
        done_rounds.update(store, found.id, attempt=last.attempt)
        done_rounds.end(store, found.id, last.outcome, last.note, last.checks)
        return done_rounds.get(store, found.id)
    _start(store, found)
    return done_rounds.get(store, found.id)


def attempt(store: Store, rounds: list[Round], what: Asked, run_id: int) -> int:
    """Which try the turn `run_id` is, the first being 1."""
    last = next((each for each in reversed(rounds) if each.by != done_rounds.DELIVERY), None)
    if last is None or last.step_run != (what.step.id if what.step else None):
        return 1
    if what.step and last.run_id <= what.step.since_run:  # the owner chose Retry
        return 1
    if last.by == done_rounds.HOOK and last.run_id == run_id and last.status == done_rounds.ENDED:
        return last.attempt  # the same work, as the hook left it
    if last.status != done_rounds.SENT or done_rounds.owner_wrote(store, last.chat_id, last.run_id):
        return 1
    return last.attempt + 1


def _start(store: Store, found: Round) -> None:
    """Start the process that runs the checks; one that fails to start is tried again by
    `resume`, as its claimer is gone then."""
    try:
        done_rounds.update(store, found.id, pid=launcher.launch_done(found.id))
    except Exception as exc:
        done_rounds.update(store, found.id, pid=None)
        print(f"checking the work of {found.chat_id} failed to start: {exc!r}", file=sys.stderr)


# -- what follows ---------------------------------------------------------------------------


def _follow(store: Store, lead: Agent, found: Round, launch: Launch) -> None:
    if found.outcome == done_rounds.FAILED and found.attempt < found.tries:
        _send_back(store, lead, found, launch)
    elif found.outcome in (done_rounds.FAILED, done_rounds.ERROR, done_rounds.NEEDS_OK):
        _ask(store, lead, found)


def _send_back(store: Store, lead: Agent, found: Round, launch: Launch) -> None:
    prompt = told(found)
    with store.transaction() as conn:
        if not done_rounds.move(conn, found, done_rounds.SENT):
            return
        run_id = store.insert_run(conn, lead.id, prompt)
        conn.execute("UPDATE done_rounds SET fix_run = ? WHERE id = ?", (run_id, found.id))
        if found.step_run is not None and (step := step_runs.get_step(store, found.step_run)):
            step_runs.mark_own(conn, step, run_id)
    run = store.get_run(run_id)
    assert run is not None
    try:
        launch(run)
    except Exception as exc:  # it stays queued
        print(f"launching run {run_id} failed: {exc!r}", file=sys.stderr)


def failures(found: Round) -> list[dict[str, Any]]:
    bad = (done_rounds.FAILED, done_rounds.ERROR)
    return [check for check in found.checks if check["state"] in bad]


def told(found: Round) -> str:
    """The failure as the lead's next instruction."""
    lines = [
        f"{config.PROJECT_NAME} checked the work, and it is not done yet"
        f" (try {found.attempt} of {found.tries}):"
    ]
    for check in failures(found) or [{"note": found.note or ""}]:
        lines += ["", check["note"]]
        if check.get("log") and (tail := _tail(check["log"])):
            fence = "`" * max(3, _longest_run(tail) + 1)
            lines += ["", "The end of its output:", fence, tail, fence]
    lines += ["", "Fix the cause, not the check, then end your turn: the work is checked again."]
    return "\n".join(lines)


def _tail(log: str) -> str:
    try:
        text = Path(log).read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return ""
    return redact(text)[-TAIL:]


def _longest_run(text: str) -> int:
    return max(
        (len(part) for part in "".join(c if c == "`" else " " for c in text).split()), default=0
    )


def _ask(store: Store, lead: Agent, found: Round) -> None:
    """Ask the owner, once."""
    if found.outcome == done_rounds.NEEDS_OK:
        others = any(check["state"] == done_rounds.PASSED for check in found.checks)
        why, ask = ("The checks pass." if others else ""), "Is this done?"
        options = [OK]
    elif found.outcome == done_rounds.ERROR:
        why, ask, options = found.note or "", "What now?", [AGAIN, GO_ON]
    else:
        tries = "1 try" if found.attempt == 1 else f"{found.attempt} tries"
        why, ask, options = f"Not done after {tries}: {found.note}", "What now?", [MORE, GO_ON]
    if found.step_run is not None:
        options.append(STOP)
    why = fit_line(why, QUESTION_CHARS - len(ask) - 2)
    if why and why[-1] not in ".…":
        why += "."
    card = [decisions.item(*decisions.check(f"{why} {ask}".strip(), options, None))]
    with store.transaction() as conn:
        if not done_rounds.move(conn, found, done_rounds.ASKED):
            return
        decision_id = decisions.insert(conn, lead, card, KIND)
        conn.execute("UPDATE done_rounds SET decision = ? WHERE id = ?", (decision_id, found.id))
    decisions.announce(store, decision_id)


def turn_starts(store: Store, agent: Agent) -> None:
    """As a turn of an agent of a chat starts: what the owner was asked about the chat's work is
    taken back, as the work changes now. It is asked again after the turn."""
    lead = task_workflow.chat_lead(store, agent.id)
    if lead is None:
        return
    rounds = done_rounds.of_chat(store, lead.id)
    last = next((each for each in reversed(rounds) if each.by == done_rounds.TURN), None)
    if last is None or last.status != done_rounds.ASKED:
        return
    with store.transaction() as conn:
        if not done_rounds.move(conn, last, done_rounds.WITHDRAWN):
            return
    decisions.withdraw_kind(store, lead.id, KIND, "the chat went on")


# -- the owner's answer ---------------------------------------------------------------------


def asks_for_ok(store: Store, decision: decisions.Decision) -> bool:
    """Whether the decision only waits for the owner's OK, with nothing failed."""
    found = done_rounds.by_decision(store, decision.id)
    return found is not None and found.outcome == done_rounds.NEEDS_OK


def prepare(
    store: Store, decision: decisions.Decision, given: Any, by: str | None = None
) -> tuple[str, decisions.Delivery]:
    """The owner's answer (decisions.answer's `prepare`), or that of `by` (overnight.BY). STOP is
    core/steps.prepare_stop's. Words that are none of the options go to the lead, as its next
    instruction. Raises ValueError."""
    chosen = decisions.choose(decision.options, given)
    found = done_rounds.by_decision(store, decision.id)
    if found is None or found.status != done_rounds.ASKED:
        raise ValueError(f"decision #{decision.id}: the chat no longer waits for it")

    def move(status: str, note: str | None = None, **values: Any) -> None:
        with store.transaction() as conn:
            if not done_rounds.move(conn, found, status, **values):
                raise ValueError(f"decision #{decision.id}: the chat no longer waits for it")
            if note:
                record.chat_note(conn, found.chat_id, note)

    def undo() -> None:
        with store.transaction() as conn:
            conn.execute(
                "UPDATE done_rounds SET status = ? WHERE id = ? AND status = ?",
                (done_rounds.ASKED, found.id, done_rounds.ANSWERED),
            )

    if chosen == OK and OK in decision.options:
        checks = [
            {**check, "state": done_rounds.PASSED, **({"by": by} if by else {})}
            if check["name"] == OWNER
            else check
            for check in found.checks
        ]
        said = "Overnight mode said that it is done." if by else "You said that it is done."
        values = {"outcome": done_rounds.PASSED, "checks": checks}
        return chosen, decisions.Delivery(None, lambda: move(done_rounds.ANSWERED, said, **values))
    if chosen == GO_ON and GO_ON in decision.options:
        said = "You let the work go on although it is not done."
        values = {"outcome": done_rounds.LET}
        return chosen, decisions.Delivery(None, lambda: move(done_rounds.ANSWERED, said, **values))
    if chosen == AGAIN and AGAIN in decision.options:
        fresh = {"outcome": None, "note": None, "checks": [], "pid": None, "decision": None}
        return chosen, decisions.Delivery(None, lambda: move(done_rounds.RUNNING, **fresh))
    message = f"Decision #{decision.id} — {decision.question}\nAnswer: {chosen}"
    if chosen == MORE and MORE in decision.options:
        message += f"\n\n{told(found)}"
    return chosen, decisions.Delivery(message, lambda: move(done_rounds.ANSWERED), undo)


# -- the Stop hook --------------------------------------------------------------------------


def stop_hook(store: Store, run_id: int, agent: Agent) -> list[str] | None:
    """The command of the Stop hook that runs the project's checks as the turn ends
    (core/done_stop.py); None: the turn has none."""
    lead = task_workflow.chat_lead(store, agent.id)
    if lead is None or lead.id != agent.id:
        return None
    what = asked(store, lead, run_id)
    if what is None or not set(what.names) & set(COMMANDS):
        return None
    # -P: the working directory is the agent's, and no module of it may stand in for ours.
    return [sys.executable, "-P", "-m", "agentd.core.done_stop", agent.id, str(run_id)]


def busy(store: Store, lead: Agent, run_id: int) -> bool:
    """Whether anything but the turn `run_id` is under way in the chat: a queued message, a
    sub-agent, a question to the owner."""
    agents = store.list_agents(lead.project)
    team = {lead.id, *access.descendants(agents, lead.id)}
    if any(run.agent_id in team and run.id != run_id for run in store.active_runs()):
        return True
    return any(each.agent_id in team and each.kind != "memory" for each in decisions.listing(store))


# -- what the IDE shows ---------------------------------------------------------------------


def view(store: Store, chat_id: str) -> dict[str, Any] | None:
    """The chat's latest checks: {id, state, attempt, tries, by, checks: [{name, text, state,
    note}], started_at, ended_at}; None: none ran. `state`: running, passed, failed, waiting (on
    you) or let (you let it go on)."""
    rounds = done_rounds.of_chat(store, chat_id)
    shown = [
        each
        for each in rounds
        if each.outcome != done_rounds.MOVED
        # A Stop hook whose turn was stopped ends without a word.
        and not (
            each.by == done_rounds.HOOK
            and each.status == done_rounds.RUNNING
            and not pid_alive(each.pid)
        )
    ]
    if not shown:
        return None
    last = shown[-1]
    if last.status == done_rounds.RUNNING:
        state = "running"
    elif last.status == done_rounds.ASKED or (last.outcome == done_rounds.NEEDS_OK):
        state = "waiting"
    elif last.done:
        state = last.outcome or done_rounds.PASSED
    else:
        state = "failed"
    return {
        "id": last.id,
        "state": state,
        "attempt": last.attempt,
        "tries": last.tries,
        "by": last.by,
        "checks": [
            {"name": c["name"], "text": c.get("text"), "state": c["state"], "note": c.get("note")}
            for c in last.checks
        ],
        "started_at": last.started_at,
        "ended_at": last.ended_at,
    }
