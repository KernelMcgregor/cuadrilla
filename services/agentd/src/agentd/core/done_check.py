"""Runs the checks of what *done* means on a chat's work, in a process of its own
(`python -m agentd.core.done_check ROUND`, started by launcher.launch_done): a test suite or a
review may take minutes. Then it moves the chat on, as core/done_means.py says.

In this order, the next only once the ones before have passed:

1. **The project's `checks`** (tests, lint, type check, build), each with its own result. All of
   them run, so that the lead hears of every failure at once.
2. **The Preview** (core/done_preview.py).
3. **The review** (core/done_review.py): an agent with a fresh context reads the diff against what
   was asked.
4. **The owner's OK,** which core/done_means.py asks for.

A check that passed on the same files before is not run again (done_rounds.passed). When the files
changed while they were checked, the results say nothing: they are checked once more. A chat that
went on meanwhile is left alone, and checked after its next turn.
"""

from __future__ import annotations

import os
import signal
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

from .. import (
    automation,
    copies,
    devserver,
    done_rounds,
    git,
    preview,
    record,
    rules,
    task_workflow,
)
from ..done_rounds import Round
from ..models import COMPACT, Agent
from ..store import Store
from . import commands as runs
from . import done_means, done_preview, done_review, env_files, git_steps, lifecycle, steps

PASSES = 2  # times the checks start over because the files changed under them
Check = dict[str, Any]


class Moved(Exception):
    """The chat went on while its work was checked."""


def _went_on(store: Store, found: Round) -> bool:
    """Whether the lead has a turn after the one that is judged."""
    return any(
        run.id > found.run_id and store.meta(run.id).kind != COMPACT
        for run in store.runs_of(found.chat_id)
    )


def commands(store: Store, lead: Agent, owner: Agent, wants: list[str]) -> list[Check]:
    """The project's checks to run, or one entry that says why there is none."""
    if not set(wants) & set(done_means.COMMANDS):
        return []
    try:
        found = runs.commands_of(store, lead, owner, owner.cwd)
    except rules.RuleError as exc:
        note = f"Tests, lint and build are not checked: {exc}."
        return [_check(done_rounds.COMMAND, "The project's checks", done_rounds.UNCHECKED, note)]
    return [_check(done_rounds.COMMAND, command, cwd=cwd) for command, cwd in found]


def _check(name: str, text: str, state: str = done_rounds.PENDING, note: str | None = None,
           **more: Any) -> Check:  # fmt: skip
    return {"name": name, "text": text, "state": state, "note": note, **more}


def run_checks(
    store: Store,
    found: Round,
    lead: Agent,
    owner: Agent,
    went_on: Callable[[], bool],
) -> tuple[str, str | None, list[Check]]:
    """Check the work: the outcome (done_rounds.PASSED, FAILED, ERROR or NEEDS_OK), why, and each
    check. The round shows them as they go. Raises Moved."""
    folder = task_workflow.task_dir(lead) / "history" / "checks" / str(found.id)
    checks: list[Check] = []
    for _ in range(PASSES):
        work = done_means.work_of(store, lead, owner)
        if work is None:
            return done_rounds.PASSED, None, []
        checks = commands(store, lead, owner, found.wants)
        checks += [
            _check(name, "")
            for name in (done_means.PREVIEW, done_means.REVIEW, done_means.OWNER)
            if name in found.wants
        ]
        done_rounds.update(store, found.id, work=work, checks=checks)
        outcome, note = _run(store, found, lead, owner, work, checks, folder, went_on)
        if went_on():
            raise Moved
        if done_means.work_of(store, lead, owner) == work:
            return outcome, note, checks
    note = "The files kept changing while they were checked"
    for check in checks:
        check["state"] = done_rounds.PENDING  # they say nothing about the files as they are
    return done_rounds.ERROR, note, checks


def _run(
    store: Store,
    found: Round,
    lead: Agent,
    owner: Agent,
    work: str,
    checks: list[Check],
    folder: Path,
    went_on: Callable[[], bool],
) -> tuple[str, str | None]:
    proven = done_rounds.passed(store, lead.id, work)
    failed = _failed_in_hook(store, found, work)

    def show(check: Check, state: str, note: str | None = None, **more: Any) -> None:
        check.update(state=state, note=note, **more)
        done_rounds.update(store, found.id, checks=checks)

    for number, check in enumerate(checks, 1):
        if check["name"] != done_rounds.COMMAND and (bad := _bad(checks)):
            return _outcome(bad)
        if check["state"] == done_rounds.UNCHECKED:
            continue
        if done_rounds.key(check) in proven:
            show(check, done_rounds.PASSED)
            continue
        if known := failed.get(done_rounds.key(check)):
            show(check, done_rounds.FAILED, known["note"], log=known.get("log"))
            continue
        if check["name"] == done_means.OWNER:
            show(check, done_rounds.WAITING)
            return done_rounds.NEEDS_OK, None
        if went_on():
            raise Moved
        show(check, done_rounds.RUNNING)
        if check["name"] == done_rounds.COMMAND:
            log = folder / f"check-{number}.log"
            why = runs.run_one(check["text"], check["cwd"], log)
            env_files.clean(store, owner, log)
            show(check, done_rounds.FAILED if why else done_rounds.PASSED, why, log=str(log))
        elif check["name"] == done_means.PREVIEW:
            show(check, *done_preview.check(store, owner))
        else:
            show(check, *done_review.check(store, found, lead, owner))
    bad = _bad(checks)
    return _outcome(bad) if bad else (done_rounds.PASSED, None)


def _bad(checks: list[Check]) -> list[Check]:
    return [each for each in checks if each["state"] in (done_rounds.FAILED, done_rounds.ERROR)]


def _outcome(bad: list[Check]) -> tuple[str, str]:
    """A failure goes to the lead, so it counts before what could not be finished."""
    failed = [each for each in bad if each["state"] == done_rounds.FAILED]
    note = "; ".join(str(each["note"]) for each in failed or bad)
    return (done_rounds.FAILED if failed else done_rounds.ERROR), note


def _failed_in_hook(store: Store, found: Round, work: str) -> dict[tuple[str, str, str], Check]:
    """What failed on the same files as the same turn ended (core/done_stop.py)."""
    return {
        done_rounds.key(check): check
        for each in done_rounds.of_chat(store, found.chat_id)
        if each.by == done_rounds.HOOK and each.run_id == found.run_id and each.work == work
        for check in each.checks
        if check["state"] == done_rounds.FAILED
    }


def prove(
    store: Store, lead: Agent, owner: Agent, wants: list[str], went_on: Callable[[], bool]
) -> tuple[str, str | None]:
    """For a delivery (core/git_deliver.py): whether every check of `wants` passed on the work as
    it is, running those that have not: done_rounds.PASSED, or what else it came to and why. A
    check that nothing can make has not passed. Raises Moved, GitError and CopyError."""
    work = done_means.work_of(store, lead, owner)
    turns = store.runs_of(lead.id)
    if work is None or not turns:
        return done_rounds.PASSED, None
    found = done_rounds.begin(
        store, lead.id, turns[-1].id, done_rounds.DELIVERY, wants, work, pid=os.getpid()
    )
    assert found is not None
    try:
        outcome, note, checks = run_checks(store, found, lead, owner, went_on)
    except BaseException:
        done_rounds.end(store, found.id, done_rounds.MOVED, None, [])
        raise
    done_rounds.end(store, found.id, outcome, note, checks)
    unproven = [each for each in checks if each["state"] == done_rounds.UNCHECKED]
    if outcome == done_rounds.PASSED and unproven:
        note = "; ".join(str(each["note"]).rstrip(".") for each in unproven)
        return done_rounds.UNCHECKED, note
    return outcome, note


def needs_ok(store: Store, lead: Agent, owner: Agent, profile: dict[str, Any]) -> bool:
    """Whether *done means* in the kept profile asks for the owner's OK, and the work has none."""
    if done_means.OWNER not in profile[automation.DONE_MEANS]:
        return False
    work = done_means.work_of(store, lead, owner)
    given = done_rounds.passed(store, lead.id, work) if work else set()
    return not any(name == done_means.OWNER for name, *_ in given)


def unproven(
    store: Store,
    lead: Agent,
    owner: Agent,
    profile: dict[str, Any],
    went_on: Callable[[], bool],
    but: str = "",
) -> str | None:
    """Why what *done means* in the kept profile asks for, the owner's OK (needs_ok) and `but`
    aside, does not hold for the work as it is; None: it does. As `prove`."""
    wants = [name for name in profile[automation.DONE_MEANS] if name not in (but, done_means.OWNER)]
    outcome, why = prove(store, lead, owner, wants, went_on)
    if outcome == done_rounds.PASSED:
        return None
    return (why or "its checks did not pass").rstrip(".")


def say(store: Store, found: Round, outcome: str, note: str | None, checks: list[Check]) -> None:
    """The lines in the chat about what the checks came to."""
    told = {
        each["note"]
        for before in done_rounds.of_chat(store, found.chat_id)
        if before.id != found.id
        for each in before.checks
        if each["state"] == done_rounds.UNCHECKED
    }
    lines = [
        each["note"]
        for each in checks
        if each["state"] == done_rounds.UNCHECKED and each["note"] not in told
    ]
    if outcome == done_rounds.FAILED:
        lines.append(f"Not done yet (try {found.attempt} of {found.tries}): {note}.")
    elif names := [_named(each) for each in checks if each["state"] == done_rounds.PASSED]:
        lines.append(f"Checked, and it passed: {', '.join(names)}.")
    with store.connection() as conn:
        for line in lines:
            record.chat_note(conn, found.chat_id, line)


def _named(check: Check) -> str:
    names = {
        done_means.REVIEW: "the review",
        done_means.PREVIEW: "the Preview",
        done_means.OWNER: "your OK",
    }
    return names.get(check["name"]) or f"`{check['text']}`"


def _end(store: Store, found: Round, outcome: str, note: str | None, checks: list[Check]) -> bool:
    """End the round of this process (done_rounds.end). The chat works on until `main` has moved
    it on."""
    store.mark_check_settling(found.chat_id, os.getpid(), True)
    return done_rounds.end(store, found.id, outcome, note, checks)


def check_round(store: Store, round_id: int) -> None:
    """Run the round's checks and record what they came to."""
    found = done_rounds.get(store, round_id)
    if found is None or found.status != done_rounds.RUNNING:
        return
    lead = store.get_agent(found.chat_id)
    owner = git_steps.tree_of(store, lead) if lead else None
    if lead is None or owner is None:
        _end(store, found, done_rounds.MOVED, None, [])
        return
    try:
        outcome, note, checks = run_checks(
            store, found, lead, owner, lambda: _went_on(store, found)
        )
    except Moved:
        _end(store, found, done_rounds.MOVED, None, [])
        return
    except (git.GitError, copies.CopyError, OSError) as exc:
        now = done_rounds.get(store, found.id) or found
        outcome, note, checks = (
            done_rounds.ERROR,
            f"The work could not be checked: {exc}",
            now.checks,
        )
    if _end(store, found, outcome, note, checks):
        say(store, found, outcome, note, checks)


def _stopped(signum: int, frame: object) -> None:
    raise SystemExit(1)


def main(round_id: int) -> None:
    os.environ.pop(devserver.TURN_ENV, None)
    preview.take_secret()  # the desktop's: no command gets it
    store = Store()
    launch = lifecycle.attach(store)
    signal.signal(signal.SIGTERM, _stopped)  # the owner's Stop: what a check runs ends with it
    found = done_rounds.get(store, round_id)
    if found is None:
        return
    try:
        try:
            check_round(store, round_id)
        except Exception as exc:  # nobody foresaw it: the owner is asked, and not tried for ever
            _end(store, found, done_rounds.ERROR, f"The work could not be checked: {exc!r}", [])
        if found.step_run is not None:
            steps.drive(store, found.chat_id, launch)
        lifecycle.came_to_rest(store, found.chat_id, launch)
    finally:
        store.mark_check_settling(found.chat_id, os.getpid(), False)


if __name__ == "__main__":
    main(int(sys.argv[1]))
