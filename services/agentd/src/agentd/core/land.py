"""Land: the owner has a chat's work go into its base, whatever its automation profile says (#735).

A pull request is core/open_pr.py's. The two other ways need none:

- **merge**: a merge commit of the chat's branch into the base, always one (`--no-ff`);
- **push**: the base moves on to the chat's branch, only while it hasn't moved itself.

`land_options` is what the owner sees first: for each repository the chat changed, what each way
would do or why it can't. `land` takes what they saw, each repository's commit and its base's, and
refuses anything newer on either. `set_land_base` chooses the base: any branch, also another chat's, to stack work on
it.

How it lands, in each repository:

1. The base is this machine's when that has all of the remote's, so commits the owner has not
   pushed go along (`unpushed`); else the remote's. The two having parted is refused.
2. The merge is made without a checkout, so none is touched when files conflict: those are
   resolved in the chat's worktree first (core/conflicts.py).
3. The remote's base moves as a fast-forward: never forced, refused when it moved meanwhile.
4. Then this machine's base follows, in the checkout that has it. With no remote, or a base only
   here, this is the only step.

Everything that can be refused is asked in every repository before the first one lands. Git can't
land several at once: what stops half-way says what it did, and the rest can be landed after.

A branch is protected when the project says so (`protected_branches`) or its host does, and refuses
both ways; one that can't be asked about counts as protected, but for a remote that is on neither
GitHub nor GitLab, whose own rules are all there is. Only the owner lands: an agent that calls the
service lacks their secret (owner.py).
"""

from __future__ import annotations

import contextlib
import fnmatch
import sqlite3
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .. import automation, git, hosts, landing, repo_trees, rules
from ..errors import OrchestratorError
from ..landing import MERGE, PUSH
from ..models import Agent, Project
from ..store import Store
from . import chats, git_deliver, git_steps, open_pr, ready, step_end, steps, usage
from .chats import Facade
from .step_end import Delivery

FILES_NAMED = 5  # of those that conflict


UNFINISHED = "a {} on `{}` is not finished: finish or abort it in Conflicts"


class Refused(RuntimeError):
    """The work can't land that way; the message says why."""


class Conflicts(Refused):
    """Both branches changed the same lines, of `files`."""

    def __init__(self, why: str, files: list[str]) -> None:
        super().__init__(why)
        self.files = files


@dataclass(frozen=True)
class Base:
    """The branch the work goes into. `tip`: the commit it is at; `here`: this machine's, `there`:
    the remote's, None without one; `unpushed`: how many commits only this machine has."""

    name: str
    remote: str | None
    tip: str
    here: str | None
    there: str | None
    unpushed: int = 0


@dataclass(frozen=True)
class Other:
    """Another chat, whose branch work can be stacked on."""

    id: str
    title: str
    branch: str


# -- the base ---------------------------------------------------------------------------------


def _others(orch: Facade, project: Project, lead: Agent) -> list[Other]:
    """The project's other chats that have a branch, archived ones aside."""
    trees = repo_trees.of_project(orch.store, project.name)
    archived = orch.store.archived(project.name)
    found = []
    for chat in chats.leads(orch.store, orch.store.list_agents(project.name)):
        if chat.id == lead.id or chat.id in archived:
            continue
        tree = git_steps.tree_of(orch.store, chat)
        if tree is None:
            continue
        here = trees.get(tree.id)
        if branch := tree.branch or (here[0].branch if here else None):
            found.append(Other(chat.id, chat.title or chat.name, branch))
    return found


def started_from(store: Store, project: Project, chat_id: str) -> str | None:
    """The branch the chat's work goes into: the chosen one, else the one its own started from."""
    if chosen := landing.base_of(store, chat_id):
        return chosen
    chat = store.get_agent(chat_id)
    if chat is None:
        return None
    if project.git:
        return _named(project.path, chat.base_ref or project.base_branch)
    trees = repo_trees.read(store, chat)
    return _named(trees[0].repo, trees[0].base_ref) if trees else None


def _named(repo: str | Path, ref: str) -> str:
    """The branch of a base that may be the remote's, `origin/develop`."""
    try:
        remote = git.remote_of(repo)
    except git.GitError:
        return ref
    return ref.removeprefix(f"{remote}/") if remote else ref


def _stack(
    store: Store, project: Project, first: str | None, others: list[Other]
) -> list[dict[str, Any]]:
    """The branches under the chat's own, each on the next: {branch, chat}, `chat` its title."""
    by_branch = {other.branch: other for other in others}
    stack: list[dict[str, Any]] = []
    name = first
    while name and all(each["branch"] != name for each in stack):
        other = by_branch.get(name)
        stack.append({"branch": name, "chat": other.title if other else None})
        name = started_from(store, project, other.id) if other else None
    return stack


def set_land_base(
    orch: Facade, project_name: str, chat_id: str, branch: str | None, proof: str | None = None
) -> dict[str, Any]:
    """Have the chat's work go into `branch` from now on (None: where it goes by itself), also
    when its profile lands it; returns land_options."""
    open_pr.owner_only(proof)
    lead = chats.chat_lead(orch, project_name, chat_id)
    project = orch.project(lead.project or "")
    if branch is not None:
        if not git.valid_branch(branch):
            raise OrchestratorError(f"`{branch}` is not a branch's name")
        try:
            work = open_pr.deliveries(orch, lead)
            if any(each.branch == branch for each in work):
                raise OrchestratorError(f"`{branch}` can't land in itself: pick another base")
            refs = [landing.ref_in(each.repo, git.remote_of(each.repo), branch) for each in work]
        except (step_end.EndError, git.GitError, OSError) as exc:
            raise OrchestratorError(str(exc)) from None
        if not any(refs):
            raise OrchestratorError(f"there is no branch `{branch}` in what the chat changed")
        own = {each.branch for each in work}
        others = _others(orch, project, lead)
        # Not `lead` itself, which is no `other`: its branch ends the walk.
        if any(each["branch"] in own for each in _stack(orch.store, project, branch, others)):
            raise OrchestratorError(
                f"`{branch}` is stacked on this chat's work already: it can't be its base too"
            )
    landing.set_base(orch.store, lead.id, branch)
    return land_options(orch, project_name, chat_id)


def base_now(each: Delivery, name: str) -> Base:
    """The base as it is now, the remote asked. Raises Refused or GitError."""
    remote = git.remote_of(each.repo)
    env = git.own_env()
    here = git.resolve_commit(each.repo, f"refs/heads/{name}", env)
    there = git.remote_tip(each.repo, remote, name, hosts.PUSH_SECONDS) if remote else None
    if here is None and there is None:
        raise Refused(f"there is no branch `{name}`{each.where}")
    if there is None or here is None:
        return Base(name, remote, here or there or "", here, there)
    if git.is_ancestor(each.repo, here, there):
        return Base(name, remote, there, here, there)
    if git.is_ancestor(each.repo, there, here):
        args = ("rev-list", "--count", f"{there}..{here}", "--")
        ahead = git.git(each.repo, *args, timeout=git.CHECK_TIMEOUT)
        return Base(name, remote, here, here, there, int(ahead))
    raise Refused(
        f"`{name}`{each.where} has commits here that {remote} lacks, and the other way round:"
        f" pull `{name}` first"
    )


def protected(each: Delivery, base: Base) -> str | None:
    """Why the branch takes no direct merge or push; None: it does."""
    said = f"`{base.name}`{each.where} is protected"
    try:
        if base.remote and not git.knows_default(each.repo, base.remote):
            # Not cloned but added: the project's settings are read on the default branch.
            git.ask_default(each.repo, base.remote, hosts.PUSH_SECONDS)
        settings, where = rules.settings(each.repo)
    except (rules.RuleError, git.GitError) as exc:
        return f"whether `{base.name}`{each.where} is protected can't be read: {exc}"
    if any(fnmatch.fnmatchcase(base.name, pattern) for pattern in settings.protected_branches):
        return f"{said} (`protected_branches` in {where}): open a pull request"
    if base.there is None:
        return None
    try:
        if hosts.protected(each.tree, base.name):
            return f"{said} on its host: open a pull request"
    except hosts.HostError as exc:
        if hosts.name_of(each.tree):
            return (
                f"the host can't say whether `{base.name}`{each.where} is protected ({exc}), so it"
                " counts as protected"
            )
    return None


# -- what each way would do ---------------------------------------------------------------------


def _working(store: Store, chat: Agent) -> bool:
    team = steps.team_ids(store, chat)
    return any(run.agent_id in team for run in store.active_runs())


def _busy(store: Store, lead: Agent, others: list[Other], name: str) -> str | None:
    """Why nothing can land in the branch now: this chat works, or the one whose branch it is."""
    if _working(store, lead):
        return "the chat's agents are at work: wait for them, or stop them"
    other = next((each for each in others if each.branch == name), None)
    chat = store.get_agent(other.id) if other else None
    if other and chat and _working(store, chat):
        return f"the agents of “{other.title}” are at work on `{name}`"
    return None


def merge_tree(each: Delivery, base: Base, head: str) -> str:
    """The merge's files. Raises Refused where they conflict."""
    tree, files = git.merged_tree(each.repo, base.tip, head)
    if files:
        more = f" and {len(files) - FILES_NAMED} more" if len(files) > FILES_NAMED else ""
        names = ", ".join(f"`{path}`" for path in files[:FILES_NAMED])
        raise Conflicts(
            f"`{each.branch}` conflicts with `{base.name}`{each.where} in {names}{more}: resolve"
            " that first",
            files,
        )
    return tree


def _moved(each: Delivery, base: Base, head: str) -> bool:
    return not git.is_ancestor(each.repo, base.tip, head)


def _branches(each: Delivery, there: list[str], chats: set[str]) -> list[str]:
    """The branches to pick a base from: the remote's (`there`) and this machine's, without the
    chats', which land_options names by their titles."""
    args = ("for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads/")
    here = git.git(each.repo, *args, timeout=git.CHECK_TIMEOUT).splitlines()
    names = {*there, *here} - {each.branch}
    return sorted(name for name in names if name not in chats and not repo_trees.is_agents(name))


def _view(
    each: Delivery,
    draft: dict[str, Any],
    busy: Callable[[str], str | None],
    chosen: str | None,
    chats: set[str],
) -> dict:
    own = each.base
    if remote := git.remote_of(each.repo):
        own = own.removeprefix(f"{remote}/")
    name = draft["base"]
    if name is None:  # no remote says
        name = None if git.is_commit(own) else own
        flow = draft["flow"]
        if name != chosen and name not in chats and flow and git.branch_exists(each.repo, flow):
            name = flow
    head = git_deliver.head_of(each)
    view = {
        **draft,
        "base": name,
        "branches": _branches(each, draft["branches"], chats),
        "head": head,
        "tip": None,
        "remote": remote,
        "host": hosts.name_of(each.tree),
        "pushes": False,
        "unpushed": 0,
        "moved": False,
        "conflicts": [],
        "merging": False,
    }

    def both(why: str) -> dict[str, Any]:
        return {**view, "merge": why, "push": why}

    if draft["landed"]:
        return both(draft["blocked"])
    if left := git.unfinished(each.tree):
        view["merging"] = True
        return both(UNFINISHED.format(left[0], each.branch) + each.where)
    if name is None:
        return both(f"no base is known{each.where}: pick one")
    try:
        base = base_now(each, name)
        view |= {"tip": base.tip, "pushes": base.there is not None, "unpushed": base.unpushed}
        if git.is_ancestor(each.repo, head, base.tip):
            return both(f"`{name}`{each.where} has all of `{each.branch}` already")
        view["moved"] = _moved(each, base, head)
        merge = None
        try:
            merge_tree(each, base, head)
        except Conflicts as exc:
            merge, view["conflicts"] = str(exc), exc.files
        except (git.GitError, OSError) as exc:  # a push may still do
            merge = str(exc)
        if why := busy(name) or protected(each, base):
            return both(why)
    except (Refused, git.GitError, OSError) as exc:
        return both(str(exc))
    return {**view, "merge": merge, "push": _MOVED.format(name) if view["moved"] else None}


_MOVED = "`{}` has commits that the chat's branch lacks: merge instead"


def land_options(orch: Facade, project_name: str, chat_id: str) -> dict[str, Any]:
    """{title, body, how, chosen, stack, chats, repos}: pull_request_drafts, with how the chat's
    work can land. `how`: the profile's way, `pull_request` or `merge`; `chosen`: the base the owner
    chose, else null; `stack`: the branches under the chat's own, [{branch, chat}], `chat` the title
    of the one it is of, else null; `chats`: the others work can be stacked on, [{id, title,
    branch}], which `branches` leaves out. Each of `repos` also has `head`, the commit that would
    land; `tip`, the one its base is at (null: not known); `remote`, its remote's name, and
    `host`, GitHub, GitLab or null; `pushes`: whether the base is on the remote; `unpushed`: how many
    commits of the base here go along; `moved`: the base has commits the branch lacks;
    `conflicts`: the files both changed in ways git can't join, for conflicts.start_merge;
    `merging`: such a merge is not finished; `merge` and `push`: null, or why not.
    Asks the remotes and the host."""
    lead = chats.chat_lead(orch, project_name, chat_id)
    project = orch.project(lead.project or "")
    others = _others(orch, project, lead)
    drafts = open_pr.pull_request_drafts(orch, project_name, chat_id)
    chosen = landing.base_of(orch.store, lead.id)
    branches = repo_trees.chat_branches(orch.store, project.name)
    try:
        work = {each.name: each for each in open_pr.deliveries(orch, lead)}
        pairs = [(work[each["name"]], each) for each in drafts["repos"] if each["name"] in work]
        with ThreadPoolExecutor(max_workers=4) as pool:
            views = list(
                pool.map(
                    lambda pair: _view(
                        *pair,
                        lambda name: _busy(orch.store, lead, others, name),
                        chosen,
                        branches,
                    ),
                    pairs,
                )
            )
    except (step_end.EndError, git.GitError, OSError) as exc:
        raise OrchestratorError(str(exc)) from None
    first = next((view["base"] for view in views if not view["landed"]), None)
    return {
        **drafts,
        "how": automation.resolve(orch.store, lead.project, lead.id).value(automation.LAND),
        "chosen": chosen,
        "stack": _stack(orch.store, project, first, others),
        "chats": [{"id": each.id, "title": each.title, "branch": each.branch} for each in others],
        "repos": views,
    }


# -- landing --------------------------------------------------------------------------------------


@dataclass(frozen=True)
class _Ready:
    """A repository's work, with nothing left that refuses it. `made`: what the base becomes."""

    each: Delivery
    base: Base
    head: str
    made: str


def land(
    orch: Facade,
    project_name: str,
    chat_id: str,
    way: str,
    repos: list[dict[str, Any]],
    proof: str | None = None,
) -> dict[str, Any]:
    """Land the chat's work in each of `repos`, [{name, base, tip, head}] as land_options gave them, by
    `way`, merge or push: {landed: [{name, base, commit, note}]}. `note`: what is left to do, such
    as a checkout that could not follow, else null. `proof`: the owner's secret (owner.py)."""
    open_pr.owner_only(proof)
    if way not in landing.WAYS:
        raise OrchestratorError(f"a way to land is one of: {', '.join(landing.WAYS)}")
    lead = chats.chat_lead(orch, project_name, chat_id)
    project = orch.project(lead.project or "")
    done: list[dict[str, Any]] = []
    try:
        with git_deliver.alone(lead.id, wait=False):
            work = {each.name: each for each in open_pr.deliveries(orch, lead)}
            chosen = asked(work, repos)
            others = _others(orch, project, lead)
            pending = [_prepared(orch.store, lead, others, *each, way) for each in chosen]
            for ready_ in pending:
                done.append(_land(orch.store, lead, ready_, way))
    except git_deliver.Busy:
        raise OrchestratorError(open_pr.BUSY) from None
    except (Refused, step_end.EndError, hosts.HostError, git.GitError, OSError) as exc:
        names = " and ".join(
            f"`{each['base']}`" + (f" in {each['name']}" if each["name"] else "") for each in done
        )
        raise OrchestratorError(
            f"{exc}. Landed before that: {names}" if done else str(exc)
        ) from None
    finally:
        if done:
            repo_trees.measure(orch.store, repo_trees.read(orch.store, lead))
    ready.delivered(orch, lead)
    with contextlib.suppress(sqlite3.Error, git.GitError):  # what fails here can't undo it
        _finished(orch.store, lead, project, list(work.values()), others)
    return {"landed": done}


def _finished(
    store: Store, lead: Agent, project: Project, work: list[Delivery], others: list[Other]
) -> None:
    """Once all the chat changed has landed, now or before: it is merged, and what was stacked on it
    goes where it went."""
    last = landing.landed(store, lead.id)
    now = [last.get(each.name or "") for each in work]
    heads = [git_deliver.head_of(each) for each in work]
    if any(each is None or each.head != head for each, head in zip(now, heads, strict=True)):
        return
    bases = {each.base for each in now if each}
    if not bases & {other.branch for other in others}:  # on a stack it is merged later
        usage.note_merged(store, lead)
    if len(bases) == 1:
        _restack(store, project, work[0].branch, bases.pop(), others)


def _restack(store: Store, project: Project, branch: str, into: str, others: list[Other]) -> None:
    """What was stacked on the chat's `branch`, which has landed, goes where it went."""
    for other in others:
        if other.branch != into and started_from(store, project, other.id) == branch:
            landing.set_base(store, other.id, into)
            chat = store.get_agent(other.id)
            if chat:
                text = f"`{branch}` landed in `{into}`, so this chat's work now goes there too."
                git_steps.tell(store, chat, text)


def asked(work: dict[str | None, Delivery], repos: Any) -> list[tuple[Delivery, str, str, str]]:
    """What the owner saw, checked: each repository with its base, that one's commit and its own."""
    if not isinstance(repos, list) or not repos:
        raise OrchestratorError("name at least one repository to land")
    found: dict[str | None, tuple[Delivery, str, str, str]] = {}
    for each in repos:
        given = each if isinstance(each, dict) else {}
        name, base, tip, head = (given.get(key) for key in ("name", "base", "tip", "head"))
        commits = [each for each in (tip, head) if isinstance(each, str) and git.is_commit(each)]
        if not git.valid_branch(base) or len(commits) != 2:
            raise OrchestratorError(
                "each repository needs its `base`, and the `tip` and `head` seen"
            )
        if name not in work:
            raise OrchestratorError(
                f"the chat changed nothing in `{name}`" if name else "the chat changed nothing"
            )
        found[name] = (work[name], base, *commits)
    return list(found.values())


def seen_base(each: Delivery, name: str, tip: str, head: str) -> Base:
    """The base `name`, while it and the chat's branch are at the commits the owner saw. Raises
    Refused or GitError."""
    if name == each.branch:
        raise Refused(f"`{name}` can't land in itself: pick another base")
    if git_deliver.head_of(each) != head:
        raise Refused(
            f"`{each.branch}`{each.where} has commits you haven't seen: look at them, then land"
        )
    base = base_now(each, name)
    if git.is_ancestor(each.repo, head, base.tip):
        raise Refused(f"`{name}`{each.where} has all of `{each.branch}` already")
    if base.tip != tip:  # commits here, not pushed, would go along unseen
        raise Refused(f"`{name}`{each.where} has moved since you looked: look again, then land")
    return base


def _prepared(
    store: Store,
    lead: Agent,
    others: list[Other],
    each: Delivery,
    name: str,
    tip: str,
    head: str,
    way: str,
) -> _Ready:
    """Raises Refused, with nothing changed."""
    if left := git.unfinished(each.tree):
        raise Refused(UNFINISHED.format(left[0], each.branch) + each.where)
    base = seen_base(each, name, tip, head)
    if why := _busy(store, lead, others, name) or protected(each, base):
        raise Refused(why)
    if way == PUSH:
        if _moved(each, base, head):
            raise Refused(f"{_MOVED.format(name)}{each.where}")
        return _Ready(each, base, head, head)
    tree = merge_tree(each, base, head)
    message = f"Merge branch '{each.branch}' into {name}"
    return _Ready(each, base, head, git.commit_merge(each.repo, tree, base.tip, head, message))


def _land(store: Store, lead: Agent, ready_: _Ready, way: str) -> dict[str, Any]:
    each, base, made = ready_.each, ready_.base, ready_.made
    note = None
    if (
        base.there is not None
        and base.remote
        and not git.push_commit(each.tree, base.remote, made, base.name, hosts.PUSH_SECONDS)
    ):
        raise Refused(f"`{base.name}`{each.where} moved on {base.remote} meanwhile: try again")
    if base.here is not None:
        try:
            followed = git.move_branch(each.repo, base.name, base.here, made)
            why = "it moved meanwhile"
        except git.GitError as exc:
            followed, why = False, str(exc)
        if not followed and base.there is None:
            raise Refused(f"`{base.name}`{each.where} could not take the work: {why}")
        if not followed:
            note = f"`{base.name}`{each.where} on this machine is behind: pull it ({why})"
    landing.keep(
        store,
        lead.id,
        each.name or "",
        branch=each.branch,
        head=ready_.head,
        base=base.name,
        since=base.tip,
        made=made,
        way=way,
    )
    verb = "Merged" if way == MERGE else "Pushed"
    end = f" and pushed `{base.name}`" if way == MERGE and base.there is not None else ""
    text = f"{verb} `{each.branch}` into `{base.name}`{each.where}{end} ({made[:12]})."
    git_steps.tell(store, lead, f"{text} {note[0].upper()}{note[1:]}." if note else text)
    return {"name": each.name, "base": base.name, "commit": made, "note": note}
