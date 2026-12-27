"""Pushes, opens and merges what a chat did, as its automation profile says, in a process of its
own (`python -m agentd.core.git_deliver CHAT MODE PROFILE`, started by core/git_steps.py): a push,
the host and the project's checks may take minutes. One at a time for a chat.

- **Push** (`push: commit`): the chat's branch, when it has commits the remote has not.
- **Pull request** (`draft`, `ready`): pushes and opens a draft, or pushes to the open one. A pull
  request the owner closed is not opened again. With `ready` it leaves draft once what *done means*
  asks for has passed, the review aside: a pull request is where that happens.
- **Merge** (`listed`): into the base branch, when the profile lists it and all that *done means*
  asks for has passed, by the same way and with the same refusals as a workflow's end
  (step_end.merge_all).

What passed counts for the very files of the commit only (done_rounds.passed); what has not is
checked here (done_check.prove). The owner's OK is not asked for here: without it nothing is ready
or merged, and the chat says so.

The last two only for a chat whose workflow leaves them to the profile
(task_workflow.profile_opens), and only while it is at rest: a chat that went on meanwhile comes
here again when it rests. The same commits under the same profile have nothing more to do
(`chat_deliveries`), unless a push or the host failed.
"""

from __future__ import annotations

import contextlib
import fcntl
import json
import os
import sqlite3
import sys
from collections.abc import Iterator
from typing import Any

from .. import (
    automation,
    config,
    copies,
    devserver,
    done_rounds,
    git,
    hosts,
    preview,
    repo_trees,
    step_runs,
    task_workflow,
)
from ..models import Agent, Project
from ..store import Store
from ..textfmt import fit_line
from . import done_check, done_means, git_steps, step_end, steps, usage
from .done_check import Moved
from .step_end import Delivery


class Busy(Exception):
    """Another delivery of the chat is going on."""


@contextlib.contextmanager
def alone(chat_id: str, wait: bool = True) -> Iterator[None]:
    """Hold the chat's deliveries: the profile's and the owner's (core/open_pr.py) never overlap.
    Without `wait`, raises Busy while another one holds them."""
    with open(config.runtime_dir() / f"deliver-{chat_id}.lock", "w") as file:
        try:
            fcntl.flock(file, fcntl.LOCK_EX if wait else fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Busy from None
        yield


def deliver(store: Store, chat_id: str, mode: str, profile: dict[str, Any]) -> None:
    """Take the steps (module doc); what fails is an error in the chat."""
    lead = store.get_agent(chat_id)
    project = store.get_project(lead.project) if lead and lead.project else None
    if lead is None or project is None:
        return
    with alone(chat_id):
        if mode == git_steps.DONE and steps.at_rest(store, chat_id) is None:
            return
        if mode == git_steps.DONE and chat_id in done_rounds.checking(store):
            return  # it comes here again once that has passed
        owner = git_steps.tree_of(store, lead)
        if owner is None:
            return
        try:
            work = [
                each for each in step_end.deliveries_of(store, lead, project, owner) if _ahead(each)
            ]
            if work:
                _Chat(store, lead, project, owner, profile, work).go(mode)
        except Moved:
            return
        except (
            step_end.EndError, hosts.HostError, git.GitError, copies.CopyError, OSError,
        ) as exc:  # fmt: skip
            text = f"{fit_line(str(exc), 600).rstrip('.')}. {git_steps.AGAIN}"
            git_steps.tell(store, lead, text, failed=True)
        except Exception as exc:
            git_steps.failed(store, lead, exc)


def _head(each: Delivery) -> str:
    return git.git(each.tree, "rev-parse", f"refs/heads/{each.branch}", timeout=git.CHECK_TIMEOUT)


def _ahead(each: Delivery) -> bool:
    """Whether the branch has a commit its base has not."""
    args = ("rev-list", "--count", f"{each.base}..refs/heads/{each.branch}")
    return git.git(each.tree, *args, timeout=git.CHECK_TIMEOUT) != "0"


def unsaved(each: Delivery) -> list[str]:
    """The files of the worktree with changes not committed, its task folder aside."""
    left = git.status_paths(each.tree, git.view_env(each.tree))
    return [path for path in left if not path.startswith(f"{git_steps.TASKS}/")]


class _Chat:
    """One delivery of a chat's work."""

    def __init__(
        self,
        store: Store,
        lead: Agent,
        project: Project,
        owner: Agent,
        profile: dict[str, Any],
        work: list[Delivery],
    ) -> None:
        self.store, self.lead, self.project, self.owner = store, lead, project, owner
        self.profile, self.work = profile, work
        self.checked: dict[str, str] | None = None  # the commits they ran on last
        self.dirty: list[str] = []  # the branches whose worktree has changes not committed
        self.failed = False  # the checks ran and failed: the same commits would again

    def say(self, text: str, failed: bool = False) -> None:
        git_steps.tell(self.store, self.lead, text, failed)

    def go(self, mode: str) -> None:
        opens = mode == git_steps.DONE and task_workflow.profile_opens(self.store, self.lead)
        # The merge's own part of the profile also as it is now: it may have been narrowed since.
        now = automation.resolve(self.store, self.project.name, self.lead.id).kept()
        follows = [self.profile, now, opens]
        # What this delivers: a commit that comes meanwhile is the next one's.
        heads = self.heads()
        if mode == git_steps.DONE and self._state(heads, follows) == self._last():
            return
        if self.profile[automation.PUSH] == "commit":
            for each, remote in self._remotes():
                if self._push(each, remote):
                    self.say(f"Pushed `{each.branch}`{each.where} ({_head(each)[:12]}).")
        if mode != git_steps.DONE:
            return
        if opens:
            self.dirty = [each.branch for each in self.work if unsaved(each)]
            dial = self.profile[automation.PULL_REQUEST]
            drafts = [] if dial == "you" else self._pull_requests()
            merges = self._targets(now)
            if (dial != "ready" or self._ready(drafts)) and merges:
                try:
                    self._merge(merges)
                except step_end.EndError as exc:
                    if not self.failed:
                        raise
                    self.say(f"{fit_line(str(exc), 600).rstrip('.')}. Not merged.", failed=True)
        # A merge of the base into the branch adds a commit, which the checks ran on.
        self._done(self._state(self.checked or heads, follows))

    def heads(self) -> dict[str, str]:
        return {each.name or "": _head(each) for each in self.work}

    def _state(self, heads: dict[str, str], follows: list[Any]) -> str:
        return json.dumps([heads, *follows], sort_keys=True)

    def _still(self) -> None:
        """Raise Moved once the chat works again: its worktree is its agents' then."""
        if steps.at_rest(self.store, self.lead.id) is None:
            raise Moved

    # -- what was done before --------------------------------------------------------------

    def _last(self) -> str | None:
        with self.store.connection() as conn:
            row = conn.execute(
                "SELECT state FROM chat_deliveries WHERE chat_id = ?", (self.lead.id,)
            ).fetchone()
        return row["state"] if row else None

    def _done(self, state: str) -> None:
        with self.store.connection() as conn:
            conn.execute(
                "INSERT INTO chat_deliveries (chat_id, state) VALUES (?, ?)"
                " ON CONFLICT(chat_id) DO UPDATE SET state = excluded.state",
                (self.lead.id, state),
            )

    # -- push and pull request --------------------------------------------------------------

    def _remotes(self) -> list[tuple[Delivery, str]]:
        found = [(each, git.remote_of(each.repo)) for each in self.work]
        return [(each, remote) for each, remote in found if remote]

    def _push(self, each: Delivery, remote: str) -> bool:
        """Push the branch, unless the remote has it as it is. Whether it was pushed."""
        there = f"refs/remotes/{remote}/{each.branch}"
        if git.resolve_commit(each.tree, there, git.own_env()) == _head(each):
            return False
        hosts.push(each.tree, remote, each.branch)
        return True

    def _pull_requests(self) -> list[tuple[Delivery, str]]:
        """Open the pull requests, or push to them: those that are drafts, by address."""
        drafts = []
        ready, _ = step_end.openable(self.work)  # why not is no news after every turn
        for each, remote in ready:
            found = hosts.last_pull_request(each.tree, each.branch)
            if found and found.state == "CLOSED":
                continue
            pushed = self._push(each, remote)
            if found and found.state == "OPEN":
                if pushed:
                    self.say(f"Pushed `{each.branch}`{each.where} to its pull request {found.url}.")
                if found.draft:
                    drafts.append((each, found.url))
                continue
            into = each.base.removeprefix(f"{remote}/")
            title = step_end.title_of(self.lead, "")
            url = hosts.new_pull_request(
                each.tree, each.branch, into, title, self._body(), draft=True
            )
            self.say(
                f"Opened the draft pull request {url} of `{each.branch}` into `{into}`{each.where}."
            )
            drafts.append((each, url))
        return drafts

    def _body(self) -> str:
        run = step_runs.latest(self.store, self.lead.id)
        if run is not None:
            return step_end.report_text(self.store, run)
        return f"# {self.lead.title or self.lead.name}\n"

    # -- ready and merge -------------------------------------------------------------------

    def _needs_ok(self) -> bool:
        """Whether *done means* asks for the owner's OK, and these files have none."""
        if done_means.OWNER not in self.profile[automation.DONE_MEANS]:
            return False
        work = done_means.work_of(self.store, self.lead, self.owner)
        given = done_rounds.passed(self.store, self.lead.id, work) if work else set()
        return not any(name == done_means.OWNER for name, *_ in given)

    def _ready(self, drafts: list[tuple[Delivery, str]]) -> bool:
        """Take the drafts out of draft once the checks pass; whether they passed, or nothing
        was a draft."""
        if not drafts:
            return True
        urls = " and ".join(url for _, url in drafts)
        if self._needs_ok():
            self.say(f"{urls} stays a draft: done also means your OK, which it does not have.")
            return False
        if self.dirty:  # the checks would run on more than the pull request has
            self.say(
                f"{urls} stays a draft: the worktree has changes that are not committed. Commit or"
                " discard them.",
                failed=True,
            )
            return False
        if why := self._checks_fail(but=done_means.REVIEW):
            self.say(f"{urls} stays a draft: {why}. Ask for a fix here.", failed=True)
            return False
        for each, url in drafts:
            hosts.mark_ready(each.tree, url)
            self.say(f"The checks pass: the pull request {url}{each.where} is ready for review.")
        return True

    def _checks_fail(self, but: str = "") -> str | None:
        """Why what *done means* asks for, but for `but` and the owner's OK, does not hold for
        the work as it is; None: it does."""
        self._still()
        heads = self.heads()
        wants = [
            name
            for name in self.profile[automation.DONE_MEANS]
            if name not in (but, done_means.OWNER)
        ]
        outcome, why = done_check.prove(
            self.store,
            self.lead,
            self.owner,
            wants,
            lambda: steps.at_rest(self.store, self.lead.id) is None,
        )
        self._still()
        if self.heads() != heads:
            raise Moved
        self.checked = heads
        self.failed = outcome != done_rounds.PASSED
        return (why or "its checks did not pass").rstrip(".") if self.failed else None

    def _targets(self, now: dict[str, Any]) -> list[Delivery]:
        """What the profile merges: into a branch it lists, both as the step started and now."""
        if any(each[automation.MERGE] != "listed" for each in (self.profile, now)):
            return []
        listed = set(self.profile[automation.MERGE_BRANCHES]) & set(now[automation.MERGE_BRANCHES])
        remotes = {each: git.remote_of(each.repo) or "" for each in self.work}
        return [each for each in self.work if each.base.removeprefix(f"{remotes[each]}/") in listed]

    def _merge(self, targets: list[Delivery]) -> None:
        names = " and ".join(f"`{each.branch}`{each.where}" for each in targets)
        if self._needs_ok():
            self.say(f"Did not merge {names}: done also means your OK, which it does not have.")
            return
        for each in targets:
            if each.branch in self.dirty:
                raise step_end.EndError(
                    f"`{each.branch}` is not merged: the worktree{each.where} has changes that are not"
                    " committed. Commit or discard them"
                )
        self._still()
        merged = step_end.merge_all(
            self.store, self.lead, targets, lambda tips=None: self._checks_fail()
        )
        text = "; ".join(merged)
        self.say(f"{text[0].upper()}{text[1:]}.")
        with contextlib.suppress(sqlite3.Error):  # what fails here can't undo the merge
            usage.note_merged(self.store, self.lead)
        repo_trees.measure(self.store, repo_trees.read(self.store, self.lead))


def main(chat_id: str, mode: str, profile: str) -> None:
    os.environ.pop(devserver.TURN_ENV, None)
    preview.take_secret()  # the desktop's: no command gets it
    deliver(Store(), chat_id, mode, json.loads(profile))


if __name__ == "__main__":
    main(*sys.argv[1:4])
