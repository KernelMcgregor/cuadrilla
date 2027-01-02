"""Claude Code's Stop hook (`python -P -m agentd.core.done_stop AGENT RUN`): as the turn of a
chat's lead ends, run the project's checks on its work, and give a failure back in the same turn,
with its context and its cache (core/done_means.py).

It only makes the answer quicker. The work is checked after the turn either way, so a session
without hooks, or a hook that fails, lets nothing through: every way out of here but a failed
check lets the turn end. The review, the Preview and the owner's OK come after the turn.

It is given with `--settings` (providers/claude.py), as cuadrilla's other hooks are, so nothing is
written into the worktree and nothing is left there. Claude Code reads the answer from stdout:
`{"decision": "block", "reason": ...}` has the turn go on with the reason as its instruction.
"""

from __future__ import annotations

import json
import os
import sys

from .. import done_rounds, task_workflow
from ..store import Store
from . import commands, done_check, done_means, env_files, git_steps, steps, unfinished


def stop(store: Store, agent_id: str, run_id: int) -> str | None:
    """What still fails, as the turn's next instruction; None: the turn may end."""
    lead = store.get_agent(agent_id)
    what = done_means.asked(store, lead, run_id) if lead else None
    owner = git_steps.tree_of(store, lead) if lead else None
    if lead is None or what is None or owner is None:
        return None
    if done_means.busy(store, lead, run_id) or steps.unfinished(store, lead):
        return None  # the turn is not the end of the work
    if unfinished.merging(store, lead):
        return None  # its files are half merged
    work = done_means.work_of(store, lead, owner)
    wants = [name for name in what.names if name in done_means.COMMANDS]
    if work is None or not wants:
        return None
    checks = [
        check
        for check in done_check.commands(store, lead, owner, wants)
        if check["state"] != done_rounds.UNCHECKED
    ]
    proven = done_rounds.passed(store, lead.id, work)
    if all(done_rounds.key(check) in proven for check in checks):
        return None
    found = done_rounds.begin(
        store,
        lead.id,
        run_id,
        done_rounds.HOOK,
        wants,
        work,
        attempt=done_means.attempt(store, done_rounds.of_chat(store, lead.id), what, run_id),
        tries=what.tries,
        step_run=what.step.id if what.step else None,
        pid=os.getpid(),
    )
    assert found is not None
    folder = task_workflow.task_dir(lead) / "history" / "checks" / str(found.id)
    for number, check in enumerate(checks, 1):
        if done_rounds.key(check) in proven:
            check["state"] = done_rounds.PASSED
            continue
        check["state"] = done_rounds.RUNNING
        done_rounds.update(store, found.id, checks=checks)
        log = folder / f"check-{number}.log"
        why = commands.run_one(check["text"], check["cwd"], log)
        env_files.clean(store, owner, log)
        state = done_rounds.FAILED if why else done_rounds.PASSED
        check.update(state=state, note=why, log=str(log))
    failed = [check["note"] for check in checks if check["state"] == done_rounds.FAILED]
    outcome = done_rounds.FAILED if failed else done_rounds.PASSED
    done_rounds.end(store, found.id, outcome, "; ".join(failed) or None, checks)
    found = done_rounds.get(store, found.id)
    if not failed or found is None or found.attempt >= found.tries:
        return None  # after the turn the owner is asked
    done_check.say(store, found, outcome, found.note, checks)
    done_rounds.update(store, found.id, status=done_rounds.SENT)
    return done_means.told(found)


def main(agent_id: str, run_id: int) -> None:
    sys.stdin.read()  # the hook's input: nothing in it is needed
    try:
        reason = stop(Store(), agent_id, run_id)
    except Exception as exc:  # the check after the turn says what is wrong
        print(f"the Stop hook failed: {exc!r}", file=sys.stderr)
        return
    if reason:
        print(json.dumps({"decision": "block", "reason": reason}))


if __name__ == "__main__":
    main(sys.argv[1], int(sys.argv[2]))
