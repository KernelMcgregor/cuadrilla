"""The watch of the chats' pull requests (#870): whether the app is open or not, the service asks the
host about once a minute how the checks of each one's head commit stand, records it
(pull_checks.py) and tells what changed.

It looks at the chats that are neither done nor archived, and only at branches that were pushed. A
pull request is found by its branch, whoever opened it. Once merged or closed it is not asked about
again, until the branch gets other commits or cuadrilla opens another from it. Near the host's rate limit it asks every SLOW seconds,
then waits for the limit to start again: the rest is for what you and the agents do.

A failed check's log is read only when it is asked for (`failed_log`), and never stored.
"""

from __future__ import annotations

import sys
import time
from dataclasses import dataclass, field, replace
from datetime import datetime
from typing import Any, Protocol

from .. import chat_state, git, hosts, pull_checks
from ..errors import OrchestratorError
from ..models import Agent, Project
from ..pull_checks import Change
from ..redact import redact
from ..store import Store
from ..textfmt import as_untrusted, fit_line
from . import chats, git_steps, step_end
from .step_end import Delivery

EVERY = 60.0  # seconds between two looks at a chat's pull requests
SLOW = 300.0  # near the rate limit, after a refusal that names no end, or after a failure
# The part of the rate limit left below which it slows down, and below which it waits.
SLOW_BELOW, PAUSE_BELOW = 0.2, 0.05


class Facade(Protocol):
    """What these functions use of the facade (they are its methods)."""

    store: Store

    def projects(self) -> list[Project]: ...

    def project(self, name: str) -> Project: ...


@dataclass
class Watch:
    """The pace of the watch, kept from one look to the next by who runs it (web/app.py)."""

    due: dict[str, float] = field(default_factory=dict)  # by chat: when it is looked at next
    # By chat, repository and pull request ("": none yet): not before, where once a minute is much.
    slow: dict[tuple[str, str, str], float] = field(default_factory=dict)
    paused: dict[str, float] = field(default_factory=dict)  # by host: until when it isn't asked
    changes: list[Change] = field(default_factory=list)  # what the last look found


def watch_pulls(orch: Facade, watch: Watch | None = None) -> Watch:
    """Look at the chats that are due. What fails in one is recorded there and stops no other."""
    watch = watch or Watch()
    watch.changes = []
    live: set[str] = set()
    for project in orch.projects():
        for lead in _unfinished(orch.store, project):
            live.add(lead.id)
            if watch.due.get(lead.id, 0.0) > time.time():
                continue
            watch.due[lead.id] = time.time() + EVERY
            try:
                for each in _work(orch.store, lead, project):
                    _look(orch.store, watch, lead, each)
            except step_end.EndError, git.GitError, OSError:
                continue  # its worktree can't be read now: what is known gets old (STALE_AFTER)
            except Exception as exc:  # a locked database, say
                print(f"the checks of {lead.id} could not be looked at: {exc!r}", file=sys.stderr)
    watch.due = {chat: at for chat, at in watch.due.items() if chat in live}
    watch.slow = {key: at for key, at in watch.slow.items() if at > time.time()}
    return watch


def _unfinished(store: Store, project: Project) -> list[Agent]:
    archived, given = store.archived(project.name), chat_state.read(store)
    return [
        lead
        for lead in chats.leads(store, store.list_agents(project.name))
        if lead.id not in archived
        and not (lead.id in given and given[lead.id].mark == chat_state.DONE)
    ]


def _work(store: Store, lead: Agent, project: Project) -> list[Delivery]:
    return step_end.deliveries_of(store, lead, project, git_steps.tree_of(store, lead))


def _look(store: Store, watch: Watch, lead: Agent, each: Delivery) -> None:
    repo = each.name or ""
    remote = git.remote_of(each.repo)
    if remote is None:
        return
    kept = pull_checks.pull(store, lead.id, repo)
    if kept and kept.branch != each.branch:
        pull_checks.forget(store, lead.id, repo)
        kept = None
    tip = git.resolve_commit(each.repo, f"refs/remotes/{remote}/{each.branch}", git.own_env())
    if tip is None and kept is None:
        return  # never pushed: it has no pull request
    ended = kept is not None and kept.state != "OPEN"
    if kept and ended and (tip is None or _had(each.repo, kept.head, tip)):
        return  # merged or closed, with nothing pushed since
    key = (lead.id, repo, kept.url if kept else "")
    if watch.slow.get(key, 0.0) > time.time():
        return
    host = hosts.host_of(each.repo)
    if (until := watch.paused.get(host, 0.0)) > time.time():
        if kept and kept.error is None:
            pull_checks.failed(store, lead.id, repo, _until(until))
        return
    try:
        if kept is None or ended:
            there = hosts.last_pull_request(each.tree, each.branch)
            if there is None or there.number is None:
                if kept:
                    pull_checks.forget(store, lead.id, repo)
                return
            pull_checks.found(store, lead.id, repo, each.branch, there)
            kept = pull_checks.pull(store, lead.id, repo)
            if kept is None or kept.state != "OPEN":
                # What was pushed since may get another one, whoever opens it.
                watch.slow[lead.id, repo, there.url] = time.time() + SLOW
                return
            # None of its commits was looked at yet: the first one found is news too.
            kept = replace(kept, head=None)
        now = hosts.pull_checks(each.tree, kept.url)
    except hosts.RateLimited:
        url = kept.url if kept else ""
        resets_at = hosts.rate_resets_at(each.tree, url) if url else None
        # Never sooner than a usual look, whatever the host's clock says.
        watch.paused[host] = max(resets_at or time.time() + SLOW, time.time() + EVERY)
        pull_checks.failed(store, lead.id, repo, _until(watch.paused[host]))
        return
    except hosts.HostError as exc:
        if kept is None:  # no CLI, no sign-in, another host: it seldom gets better in a minute
            watch.slow[key] = time.time() + SLOW
        pull_checks.failed(store, lead.id, repo, fit_line(str(exc), 300))
        return
    if change := pull_checks.saw(store, kept, now):
        watch.changes.append(change)
    if now.rate is None or now.rate.resets_at <= time.time():
        return
    if now.rate.left < PAUSE_BELOW:
        watch.paused[host] = now.rate.resets_at
    elif now.rate.left < SLOW_BELOW:
        watch.slow[lead.id, repo, kept.url] = time.time() + SLOW


def _had(repo: str, head: str | None, tip: str) -> bool:
    """Whether a pull request that ended at `head` had the commit `tip` of its branch. False too
    when `head` isn't known here: then it is asked."""
    if head == tip:
        return True
    there = git.resolve_commit(repo, head or "", git.own_env())
    return there is not None and git.is_ancestor(repo, tip, there)


def _until(moment: float) -> str:
    at = datetime.fromtimestamp(moment).strftime("%H:%M")
    return f"the host's rate limit is reached: its checks are read again at {at}"


def pull_checks_now(orch: Facade) -> list[dict[str, Any]]:
    """How the checks of the chats' open pull requests stand, as last seen (pull_checks.current)."""
    return pull_checks.current(orch.store)


def failed_log(
    orch: Facade, project_name: str, chat_id: str, check_id: str, repo: str | None = None
) -> str:
    """The end of the log of a check that failed on the newest commit of the chat's pull request,
    redacted and marked as data, never instructions: as an agent may get it. `repo`: which
    repository, in a folder of several. Raises OrchestratorError."""
    lead = chats.chat_lead(orch, project_name, chat_id)
    kept = pull_checks.pull(orch.store, lead.id, repo or "")
    seen = pull_checks.commit(orch.store, lead.id, repo or "", kept.head) if kept else None
    check = next((each for each in seen.checks if each.id == check_id), None) if seen else None
    if kept is None or check is None or check.state != hosts.FAILED:
        raise OrchestratorError("no such failed check on the newest commit of the pull request")
    try:
        work = _work(orch.store, lead, orch.project(project_name))
        tree = next((each.tree for each in work if (each.name or "") == kept.repo), None)
        if tree is None:
            raise OrchestratorError("the chat's worktree is gone")
        log = hosts.check_log(tree, kept.url, check.id)
    except (step_end.EndError, hosts.HostError, git.GitError, OSError) as exc:
        raise OrchestratorError(redact(str(exc))) from None
    return as_untrusted(f"the log of the check {check.name}", log)
