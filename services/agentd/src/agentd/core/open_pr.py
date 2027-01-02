"""Open PR: the owner opens a chat's pull request, whatever its automation profile says (#673).

`pull_request_drafts` is what the owner starts from, for each repository the chat changed: the base
branch and the others to pick from, a title and a description from the chat, and the pull request
the branch has. `open_pull_request` opens one, in one repository, with what the owner made of it. It
pushes the branch first, and pushes to the open one when there is one: never a second. Unlike the
profile's (core/git_deliver.py), it is a draft only when the owner says so, and one closed
before does not stop it.

It also ends the trying of the chat's work (core/ready.py): a pull request of it is your OK.

The branches are the remote's as last fetched. What fails is an OrchestratorError, for the owner to
see where they clicked; only a pull request that opened is a line in the chat.
"""

from __future__ import annotations

import os
from dataclasses import replace
from typing import Any

from .. import (
    branch_flow,
    devserver,
    git,
    hosts,
    landing,
    owner,
    pull_checks,
    repo_trees,
    step_runs,
)
from ..errors import OrchestratorError
from ..landing import Landing
from ..models import Agent
from ..redact import redact
from ..store import Store
from ..textfmt import fit_line
from . import git_deliver, git_steps, ready, step_end
from .chats import Facade, chat_lead
from .step_end import Delivery

TITLE_CHARS = 120  # of a drafted title
TITLE_LIMIT = 256  # of one the owner gives: GitHub's
COMMITS = 50  # named in a drafted description
BUSY = "this chat's work is being pushed or checked right now: try again in a moment"


def pull_request_drafts(orch: Facade, project_name: str, chat_id: str) -> dict[str, Any]:
    """{title, body, repos: [{name, branch, base, branches, files, added, removed, commits,
    uncommitted, pull_request, blocked}]}, a repository for each the chat changed; the title and
    the description are the chat's, for all of them. `name`: null for the only one; `commits`: how
    many the branch has that its own base has not, and `files`, `added` and `removed` what they
    change; `uncommitted`: files a pull request would lack; `pull_request`: {number, url,
    state, draft, base} or null, also null once the branch has commits made after its merge;
    `flow`: the repository's work branch, or null; `landed`: {base, way, commit} once all of the
    branch went into `base` without one (core/land.py), with what that changed, else null;
    `blocked`: why none can be opened now (the host can't be asked, too), or null."""
    lead = chat_lead(orch, project_name, chat_id)
    try:
        work = deliveries(orch, lead)
        landed = landing.landed(orch.store, lead.id)
        chosen = landing.base_of(orch.store, lead.id)
        project = orch.project(lead.project or "")
        flows = {each.name: each for each in branch_flow.flows(orch.store, project)}
        chats = repo_trees.chat_branches(orch.store, project.name)
        return {
            # Redacted before it is cut: half a token would not be known as one.
            "title": fit_line(redact(lead.title or lead.name), TITLE_CHARS),
            "body": redact(_body(orch.store, lead, work)),
            "repos": [
                draft_of(
                    each,
                    landed.get(each.name or ""),
                    chosen,
                    flows[each.name or ""].work.branch if (each.name or "") in flows else None,
                    chats,
                )
                for each in work
            ],
        }
    except (step_end.EndError, git.GitError, OSError) as exc:
        raise OrchestratorError(str(exc)) from None


def open_pull_request(
    orch: Facade,
    project_name: str,
    chat_id: str,
    base: str,
    title: str,
    body: str,
    repo: str | None = None,
    draft: bool = False,
) -> dict[str, Any]:
    """Push the chat's branch and open its pull request into `base`, or push to the open one:
    {number, url, state, draft, opened}. `opened`: false for one that was open already, which keeps
    its own base, title and description. `repo`: which repository, in a folder of several."""
    title = checked_title(title)
    if not git.valid_branch(base):
        raise OrchestratorError(f"`{base}` is not a branch's name")
    lead = chat_lead(orch, project_name, chat_id)
    try:
        with git_deliver.alone(lead.id, wait=False):
            each = _chosen(deliveries(orch, lead), repo)
            opened = _open(orch.store, lead, each, base, title, body, draft)
    except git_deliver.Busy:
        raise OrchestratorError(BUSY) from None
    except (step_end.EndError, hosts.HostError, git.GitError, OSError) as exc:
        raise OrchestratorError(str(exc)) from None
    ready.delivered(orch, lead)
    return opened


def checked_title(title: str) -> str:
    """The title the owner gives a pull request, on one line. Raises OrchestratorError."""
    title = " ".join(title.split())
    if not title:
        raise OrchestratorError("a pull request needs a title")
    if len(title) > TITLE_LIMIT:
        raise OrchestratorError(f"a pull request's title has at most {TITLE_LIMIT} characters")
    return title


def owner_only(proof: str | None) -> None:
    """Refuse a call that isn't the owner's, by their secret (owner.py). ORCH_TURN tells a turn
    that calls this code itself, not one that calls the service."""
    if os.environ.get(devserver.TURN_ENV) or not owner.confirmed(proof):
        raise OrchestratorError("only the owner does this: do it in the app")


def mark_drafts_ready(
    orch: Facade, project_name: str, chat_id: str, proof: str | None = None
) -> dict[str, Any]:
    """Push the chat's branch and take its pull request out of draft, in each repository that has
    a draft: {marked: [{number, url, state, draft}]}. Raises OrchestratorError, also when there is
    none. `proof`: the owner's secret (owner.py)."""
    owner_only(proof)
    lead = chat_lead(orch, project_name, chat_id)
    marked: list[dict[str, Any]] = []
    try:
        with git_deliver.alone(lead.id, wait=False):
            for each in deliveries(orch, lead):
                remote = git.remote_of(each.repo)
                found = hosts.last_pull_request(each.tree, each.branch) if remote else None
                if remote is None or found is None or found.state != "OPEN" or not found.draft:
                    continue
                hosts.push(each.tree, remote, each.branch)
                hosts.mark_ready(each.tree, found.url)
                git_steps.tell(
                    orch.store,
                    lead,
                    f"You marked the pull request {found.url}{each.where} ready for review.",
                )
                marked.append(view(replace(found, draft=False)))
    except git_deliver.Busy:
        raise OrchestratorError(BUSY) from None
    except (step_end.EndError, hosts.HostError, git.GitError, OSError) as exc:
        raise OrchestratorError(str(exc)) from None
    if not marked:
        raise OrchestratorError("the chat has no draft pull request")
    ready.delivered(orch, lead)
    return {"marked": marked}


def deliveries(orch: Facade, lead: Agent) -> list[Delivery]:
    """The chat's branch in each repository it changed. Raises EndError."""
    project = orch.project(lead.project or "")
    return step_end.deliveries_of(orch.store, lead, project, git_steps.tree_of(orch.store, lead))


def _chosen(work: list[Delivery], repo: str | None) -> Delivery:
    if not work:
        raise OrchestratorError("the chat changed nothing in Git, so there is nothing to open")
    if repo is None:
        if len(work) > 1 or work[0].name:
            raise OrchestratorError("say which repository: the folder holds several")
        return work[0]
    found = next((each for each in work if each.name == repo), None)
    if found is None:
        raise OrchestratorError(f"the chat changed nothing in `{repo}`")
    return found


def _open(
    store: Store, lead: Agent, each: Delivery, base: str, title: str, body: str, draft: bool
) -> dict[str, Any]:
    if base == each.branch:
        raise OrchestratorError(f"`{base}` cannot be merged into itself: pick another base")
    remote = git.remote_of(each.repo)
    if remote is None or not _commits(each):
        raise OrchestratorError(_cannot(each, remote))
    hosts.push(each.tree, remote, each.branch)
    found = hosts.last_pull_request(each.tree, each.branch)
    if found and found.state == "OPEN":
        return {**view(found), "opened": False}
    if git.branch_exists(each.repo, base) and step_end.base_missing(each, remote, base):
        hosts.push(each.repo, remote, base)  # another chat's, which this work is stacked on
    url = hosts.new_pull_request(each.tree, each.branch, base, title, body, draft)
    pull_checks.forget(store, lead.id, each.name or "")  # the watch may know a closed one
    kind = "draft pull request" if draft else "pull request"
    text = f"Opened the {kind} {url} of `{each.branch}` into `{base}`{each.where}."
    git_steps.tell(store, lead, text)
    return {**view(hosts.PullRequest(url, draft, "OPEN", base)), "opened": True}


def view(found: hosts.PullRequest) -> dict[str, Any]:
    return {
        "number": found.number,
        "url": found.url,
        "state": found.state.lower(),
        "draft": found.draft,
        "base": found.base,
    }


def _cannot(each: Delivery, remote: str | None) -> str:
    if remote is None:
        return f"the repository{each.where} has no remote to open a pull request on"
    return f"the chat's branch{each.where} has no commit of its own yet"


def _commits(each: Delivery) -> list[str]:
    """The subjects of the commits the branch has and its own base has not, oldest first."""
    span = f"{each.base}..refs/heads/{each.branch}"
    args = ("log", "--reverse", "--no-merges", "--format=%s", span, "--")
    return git.git(each.tree, *args, timeout=git.CHECK_TIMEOUT).splitlines()


def draft_of(
    each: Delivery, last: Landing | None, chosen: str | None, flow: str | None, chats: set[str]
) -> dict[str, Any]:
    """One of `pull_request_drafts`' repos. `last`: what landed last there; `chosen`: the base the
    owner chose for the chat's work; `flow`: the repository's work branch (branch_flow.py); `chats`:
    the branches of the project's chats."""
    remote = git.remote_of(each.repo)
    if last is not None and (last.branch, last.head) != (each.branch, git_deliver.head_of(each)):
        last = None  # it went on since
    commits = [] if last else _commits(each)
    branches = _branches(each, remote) if remote else []
    found, blocked = None, None
    if last is not None:
        blocked = f"`{each.branch}`{each.where} has landed in `{last.base}`"
    elif remote is None or not commits:
        blocked = _cannot(each, remote)
    if remote:
        try:
            found = hosts.last_pull_request(each.tree, each.branch)
            if found and _went_on(each, remote, found):
                found = None  # what came after its merge needs another
        except hosts.HostError as exc:
            blocked = blocked or str(exc)
    changes = {"files": 0, "added": 0, "removed": 0}
    try:
        changes = _changes(each, last.since if last else each.base)
    except git.GitError as exc:  # no commit in common with its base: only this one is blocked
        blocked = blocked or str(exc)
    base = _base(each, remote, branches, chosen, flow, chats)
    return {
        "name": each.name,
        "branch": each.branch,
        "base": base,
        "branches": sorted({*branches, base}) if base else branches,
        "flow": flow,
        **changes,
        "commits": len(commits),
        "uncommitted": len(git_deliver.unsaved(each)),
        "pull_request": view(found) if found else None,
        "landed": {"base": last.base, "way": last.way, "commit": last.made} if last else None,
        "blocked": blocked,
    }


def _went_on(each: Delivery, remote: str, found: hosts.PullRequest) -> bool:
    """Whether the branch has commits made after its pull request was merged. Counting those its
    base lacks won't do: after a squash the base has none of the old ones. False too when the
    commit it was merged at can't be had."""
    if found.state != "MERGED" or not found.head:
        return False
    if not git.has_commit(each.repo, remote, found.head, hosts.GH_SECONDS):
        return False
    known = [found.head, each.base]
    # The base as last fetched: merged into the branch since, its commits are no work of the chat.
    there = f"refs/remotes/{remote}/{found.base}"
    if found.base and git.resolve_commit(each.repo, there, git.own_env()):
        known.append(there)
    span = (f"refs/heads/{each.branch}", *(f"^{commit}" for commit in known))
    args = ("rev-list", "--count", "--no-merges", *span, "--")
    return git.git(each.repo, *args, timeout=git.CHECK_TIMEOUT) != "0"


def _branches(each: Delivery, remote: str) -> list[str]:
    """The remote's branches as last fetched, but for the chat's own, by name."""
    top = f"refs/remotes/{remote}/"
    args = ("for-each-ref", "--format=%(refname)", top)
    found = git.git(each.repo, *args, timeout=git.CHECK_TIMEOUT).splitlines()
    names = {ref.removeprefix(top) for ref in found}
    return sorted(names - {"HEAD", each.branch})


def _base(
    each: Delivery,
    remote: str | None,
    branches: list[str],
    chosen: str | None,
    flow: str | None,
    chats: set[str],
) -> str | None:
    """The base to start from; None: the owner picks one."""
    if remote is None:
        return None
    own = each.base.removeprefix(f"{remote}/")
    # What the owner chose, or the chat's branch that this one started from: work stacked on it.
    if own == chosen or own in chats or repo_trees.is_agents(own):
        return own
    if flow in branches:
        return flow
    try:
        default = git.default_branch(each.repo).removeprefix(f"{remote}/")
    except git.GitError:  # not known here: what the chat started from, when the remote has it
        default = own
    return default if default in branches else None


def _body(store: Store, lead: Agent, work: list[Delivery]) -> str:
    """The description: the report of the chat's workflow, else what the owner asked for first
    and the commits, by repository."""
    run = step_runs.latest(store, lead.id)
    if run is not None:
        first, _, rest = step_end.report_text(store, run).partition("\n")
        # Its first line is the chat's title, which the pull request has as its own.
        return (rest if first.startswith("# ") else f"{first}\n{rest}").lstrip("\n")
    asked = next((turn.prompt for turn in store.runs_of(lead.id) if turn.prompt.strip()), "")
    lines = [f"> {line}".rstrip() for line in asked.strip().splitlines()[: step_end.TASK_LINES]]
    made = [(each.name, subjects) for each in work if (subjects := _commits(each))]
    if made:
        lines += ["", "## Commits"]
    for name, subjects in made:
        lines += ["", *([f"**{name}**", ""] if name else [])]
        lines += [f"- {subject}" for subject in subjects[-COMMITS:]]
    return "\n".join(lines).strip() + "\n"


def _changes(each: Delivery, since: str) -> dict[str, int]:
    """What the branch's commits change against `since`, as a pull request shows it."""
    span = f"{since}...refs/heads/{each.branch}"
    args = ("diff", "--numstat", "--no-renames", "--no-ext-diff", span, "--")
    rows = git.git(each.tree, *args, timeout=git.CHECK_TIMEOUT).splitlines()
    counts = [row.split("\t")[:2] for row in rows]  # "-" for a binary file
    added, removed = (sum(int(row[at]) for row in counts if row[at] != "-") for at in (0, 1))
    return {"files": len(rows), "added": added, "removed": removed}
