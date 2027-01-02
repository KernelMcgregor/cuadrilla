"""Move work between the project's branches (#783, ADR 0038), whichever chat, worktree or checkout
they are in:

- **merge** a branch into another one;
- **rebase** a branch onto another one;
- **cherry-pick** commits onto a branch.

`branches` lists what there is to pick from. `move_plan` says what an action would do in each
repository, or why it can't, and changes nothing. `move` does it, for the commits the owner saw: a
newer one on either branch is refused.

Only one branch changes: the one merged into or picked onto, or the one rebased. What it becomes is
worked out on Git's objects first, without a checkout, so a conflict is known before anything is
touched. Then:

- **It fits:** the branch moves on to it, with the files of the worktree or the checkout that has
  it. Changes there that aren't committed stay, or refuse it where they are in the way.
- **It conflicts:** Git itself does it in the chat's worktree, or in the owner's checkout, which goes
  to the branch when no worktree has it, and stops there. The owner resolves it in Conflicts
  (core/conflicts.py, apps/desktop/src/main/conflicts.ts), and until then the chat waits
  (core/unfinished.py).

A worktree in use is refused: while an agent of its chat works, or the chat waits for the owner.
So is a branch that the project (`protected_branches`) or its host protects, as in Land. Nothing is
pushed. Only the owner moves work: an agent that calls the service lacks their secret (owner.py).
"""

from __future__ import annotations

import contextlib
import fnmatch
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

from .. import branch_flow, git, hosts, repo_trees, rules, task_workflow
from ..errors import OrchestratorError
from ..models import Agent, Project
from ..redact import redact
from ..store import Store
from . import access, git_deliver, git_steps, land, new_pull, open_pr, steps, unfinished
from .chats import Facade
from .new_pull import Repo

MERGE, REBASE, PICK = ACTIONS = ("merge", "rebase", "cherry-pick")
LISTED = 200  # commits named of each repository; all are counted
REPLAYED = 300  # commits made again one by one, at most


class Refused(RuntimeError):
    """The action can't be done; the message says why."""


@dataclass(frozen=True)
class Asked:
    """What the owner asks for. `source`: the branch it comes from, None for commits alone;
    `target`: the one merged into, rebased onto or picked onto; `commits`: those to pick."""

    action: str
    source: str | None
    target: str
    commits: tuple[str, ...] = ()

    @property
    def changes(self) -> str:
        """The branch that it changes."""
        return self.source if self.action == REBASE and self.source else self.target


@dataclass(frozen=True)
class Place:
    """Where a branch is. `path`: the worktree that has it checked out, None for none; `yours`:
    that is the owner's checkout; `lead`: the agent whose chat the branch is of, None for no
    chat's."""

    path: Path | None
    yours: bool
    lead: Agent | None


@dataclass(frozen=True)
class Plan:
    """What the action does in one repository. `tip`: the commit the changed branch is at; `head`:
    the other branch's, None for a cherry-pick; `commits`: what it brings, the oldest first;
    `made`: what the branch becomes, None when `files` conflict; `ahead`: a merge that only moves
    the branch on; `dropped`: the commits that would change nothing, up to the one that conflicts."""

    repo: Repo
    asked: Asked
    place: Place
    tip: str
    head: str | None
    commits: tuple[str, ...]
    made: str | None
    files: tuple[str, ...] = ()
    ahead: bool = False
    dropped: tuple[str, ...] = ()


# -- what there is to pick from -------------------------------------------------------------------


def branches(orch: Facade, project_name: str) -> dict[str, Any]:
    """{repos: [{name, branches: [{name, is, chat, title}]}]}, `name` null for the only one. The
    branches of each repository here: the work branch first, then the owner's by name, the release
    branch, and the chats'. `is`: `work`, `release`, `chat` or null; `chat` and `title`: of the chat it is of."""
    project = orch.project(project_name)
    repos = new_pull.repos_of(orch, project_name)
    chats = _chats(orch.store, project)
    try:
        flows = {each.name: each for each in branch_flow.flows(orch.store, project)}
        rows = [
            {"name": repo.name, "branches": _listed(repo, flows.get(repo.name or ""), chats)}
            for repo in repos
        ]
    except (git.GitError, OSError) as exc:
        raise OrchestratorError(str(exc)) from None
    return {"repos": rows}


_ORDER = ("work", None, "release", "chat")


def _listed(
    repo: Repo, flow: branch_flow.Flow | None, chats: dict[tuple[str | None, str], Agent]
) -> list[dict[str, Any]]:
    args = ("for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads/")
    names = git.git(repo.path, *args, timeout=git.CHECK_TIMEOUT).splitlines()
    rows = []
    for name in filter(git.valid_branch, names):
        lead = chats.get((repo.name, name))
        is_ = None
        if lead or repo_trees.is_agents(name):
            is_ = "chat"
        elif flow and name == flow.work.branch:
            is_ = "work"
        elif flow and flow.releases and name == flow.release.branch:
            is_ = "release"
        title = (lead.title or lead.name) if lead else None
        rows.append({"name": name, "is": is_, "chat": lead and lead.id, "title": title})
    return sorted(rows, key=lambda row: (_ORDER.index(row["is"]), row["name"]))


def _chats(store: Store, project: Project) -> dict[tuple[str | None, str], Agent]:
    """The agent at the top of each chat, by its branches: (repository, None for a project's only
    one; branch). A lead's own branch before one that a teammate has too."""
    trees = repo_trees.of_project(store, project.name)
    found: dict[tuple[str | None, str], Agent] = {}
    for agent in store.list_agents(project.name):
        own = [(None, agent.branch)] if project.git and agent.branch else []
        for key in own or [(tree.name, tree.branch) for tree in trees.get(agent.id, [])]:
            lead = task_workflow.chat_lead(store, agent.id) or agent
            if key not in found or agent.id == lead.id:
                found[key] = lead
    return found


# -- what it would do -----------------------------------------------------------------------------


def move_plan(
    orch: Facade,
    project_name: str,
    action: str,
    source: str | None,
    target: str,
    repos: list[str] | None = None,
    commits: list[str] | None = None,
) -> dict[str, Any]:
    """{action, source, target, changes, repos: [{name, tip, head, commits, count, merges, files,
    where, chat, title, pushed, lands, ahead, blocked}]}. `source`: the branch it comes from;
    `target`: the one merged into, rebased onto or picked onto; `repos`: which, in a folder of
    several (default: each that has the branches); `commits`: those to pick (default: those of
    `source` that neither `target` nor the work branch has). `changes`: the branch that changes. Of each repository:
    `commits`, [{commit, subject}], the oldest first and the last LISTED of `count`; `merges`: merge
    commits that a rebase leaves out; `files`: those that conflict; `where` it is done: `branch`
    (checked out nowhere), `checkout` (yours), `switch` (yours, which goes to the branch first),
    `chat` or `worktree`; `chat` and `title`: whose branch it is; `pushed`: a rebase of commits that
    the remote has; `lands`: the branch a rebased chat still lands in, when that is another one;
    `ahead`: the branch only moves on, with no merge commit; `blocked`: why it can't be done, else
    null. Asks the host whether the branch is protected."""
    asked = _asked(action, source, target, commits)
    project = orch.project(project_name)
    every = new_pull.repos_of(orch, project_name)
    chosen = every if repos is None else [new_pull.one_of(every, name) for name in repos]
    try:
        chats = _chats(orch.store, project)
        rows = [_row(orch.store, project, each, asked, chats) for each in chosen]
    except (git.GitError, OSError) as exc:
        raise OrchestratorError(str(exc)) from None
    if repos is None:  # those that this is not about are left out, unless it is about none
        rows = [row for row in rows if row["there"]] or rows
    for row in rows:
        del row["there"]
    return {
        "action": action,
        "source": source,
        "target": target,
        "changes": asked.changes,
        "repos": rows,
    }


def _asked(action: str, source: Any, target: Any, commits: Any) -> Asked:
    if action not in ACTIONS:
        raise OrchestratorError(f"an action is one of: {', '.join(ACTIONS)}")
    for name in (target, *([] if source is None and action == PICK else [source])):
        if not git.valid_branch(name):
            raise OrchestratorError(f"`{name}` is not a branch's name")
    if source == target:
        raise OrchestratorError(f"pick another branch than `{target}` itself")
    if commits is None:
        if source is None:
            raise OrchestratorError("name the commits to pick, or the branch they are on")
        return Asked(action, source, target)
    if action != PICK:
        raise OrchestratorError("only a cherry-pick takes commits")
    if not isinstance(commits, list) or not commits:
        raise OrchestratorError("pick at least one commit")
    if not all(isinstance(each, str) and git.is_commit(each) for each in commits):
        raise OrchestratorError("a commit is named by its whole id")
    return Asked(action, source, target, tuple(dict.fromkeys(commits)))


def _row(
    store: Store,
    project: Project,
    repo: Repo,
    asked: Asked,
    chats: dict[tuple[str | None, str], Agent],
) -> dict[str, Any]:
    row: dict[str, Any] = {
        "name": repo.name,
        "tip": None,
        "head": None,
        "commits": [],
        "count": 0,
        "merges": 0,
        "files": [],
        "where": "branch",
        "chat": None,
        "title": None,
        "pushed": False,
        "lands": None,
        "ahead": False,
        "blocked": None,
        "there": False,
    }
    try:
        tip, head = _ends(repo, asked)
        row |= {"tip": tip, "head": head, "there": True}
        place = _place(repo, asked.changes, chats)
        if place.lead:
            row |= {"chat": place.lead.id, "title": place.lead.title or place.lead.name}
        row["where"] = _where(place)
        commits = _commits(repo, asked, tip, head, _work(store, project, repo))
        row |= {"count": len(commits), "commits": _subjects(repo, commits[-LISTED:])}
        if asked.action == REBASE and head:
            row["merges"] = _count(repo, "--merges", f"{head}..{tip}")
            row["pushed"] = _pushed(repo, asked.changes, head, tip)
            if place.lead:
                lands = land.started_from(store, project, place.lead.id)
                row["lands"] = lands if lands != asked.target else None
        plan = _worked_out(repo, asked, place, tip, head, commits)
        row |= {"files": list(plan.files), "ahead": plan.ahead}
        if plan.files and place.path is None:
            row["where"] = "switch"
        _check(store, plan)
    except (Refused, git.GitError, OSError) as exc:
        row["blocked"] = str(exc)
    return row


def _where(place: Place) -> str:
    if place.path is None:
        return "branch"
    return "checkout" if place.yours else "chat" if place.lead else "worktree"


def _tip(repo: Repo, branch: str) -> str:
    found = git.resolve_commit(repo.path, f"refs/heads/{branch}", git.own_env())
    if found is None:
        raise Refused(f"there is no branch `{branch}`{repo.where}")
    return found


def _ends(repo: Repo, asked: Asked) -> tuple[str, str | None]:
    """The commits that the changed branch and the other one are at."""
    tip = _tip(repo, asked.changes)
    if asked.action == REBASE:
        return tip, _tip(repo, asked.target)
    return tip, _tip(repo, asked.source) if asked.source else None


def _place(repo: Repo, branch: str, chats: dict[tuple[str | None, str], Agent]) -> Place:
    path = git.checked_out(repo.path, branch) or git.rebasing(repo.path).get(branch)
    yours = path is not None and path.resolve() == git.repo_root(repo.path).resolve()
    return Place(path, yours, chats.get((repo.name, branch)))


def _count(repo: Repo, *args: str) -> int:
    return int(git.git(repo.path, "rev-list", "--count", *args, "--", timeout=git.CHECK_TIMEOUT))


def _pushed(repo: Repo, branch: str, onto: str, tip: str) -> bool:
    """Whether the remote has, as last fetched, a commit of the branch that a rebase makes again."""
    if repo.remote is None:
        return False
    ref = f"refs/remotes/{repo.remote}/{branch}"
    there = git.resolve_commit(repo.path, ref, git.own_env())
    return there is not None and _count(repo, there, f"^{onto}") > 0


def _work(store: Store, project: Project, repo: Repo) -> str | None:
    return branch_flow.flow_of(store, project, repo.path).work.branch


def _commits(repo: Repo, asked: Asked, tip: str, head: str | None, work: str | None) -> list[str]:
    """What the action brings, the oldest first. `work`: the project's work branch, whose commits
    are no other branch's own. Raises Refused."""
    if asked.action == REBASE and head:
        return git.to_replay(repo.path, head, tip)
    if asked.action == MERGE:
        args = ("rev-list", "--reverse", "--topo-order", f"{tip}..{head}", "--")
        return git.git(repo.path, *args, timeout=git.CHECK_TIMEOUT).splitlines()
    if not asked.commits:
        lacks = git.to_replay(repo.path, tip, head or tip)
        if not lacks or work in (None, asked.source) or not git.branch_exists(repo.path, str(work)):
            return lacks
        args = ("rev-list", str(head), f"^refs/heads/{work}", "--")
        own = set(git.git(repo.path, *args, timeout=git.CHECK_TIMEOUT).splitlines())
        if not own.intersection(lacks):
            raise Refused(f"`{asked.source}`{repo.where} has no commit of its own to pick")
        return [commit for commit in lacks if commit in own]
    for commit in asked.commits:
        if git.resolve_commit(repo.path, commit, git.own_env()) is None:
            raise Refused(f"there is no commit `{commit[:7]}`{repo.where}")
        if _count(repo, "--merges", "--no-walk", commit):
            raise Refused(f"`{commit[:7]}` is a merge: pick the commits it brought instead")
        if git.is_ancestor(repo.path, commit, tip):
            raise Refused(f"`{asked.target}`{repo.where} has `{commit[:7]}` already")
    # Whatever order they were picked in, a commit comes after those it was made on.
    args = ("rev-list", "--reverse", "--topo-order", *asked.commits, f"^{tip}", "--")
    wanted = set(asked.commits)
    listed = git.git(repo.path, *args, timeout=git.MERGE_TIMEOUT).splitlines()
    return [commit for commit in listed if commit in wanted]


def _subjects(repo: Repo, commits: list[str]) -> list[dict[str, str]]:
    if not commits:
        return []
    args = ("log", "--no-walk=unsorted", "--no-show-signature", "--format=%H%x1f%s", *commits)
    lines = git.git(repo.path, *args, "--", timeout=git.CHECK_TIMEOUT).splitlines()
    found = [line.partition("\x1f") for line in lines]
    return [{"commit": commit, "subject": redact(subject)} for commit, _, subject in found]


def _worked_out(
    repo: Repo,
    asked: Asked,
    place: Place,
    tip: str,
    head: str | None,
    commits: list[str],
    sign: bool = False,
) -> Plan:
    """What the changed branch becomes, or what conflicts. Raises Refused or GitError."""
    where = repo.where

    def become(made: str | None, files: tuple[str, ...] = (), ahead: bool = False) -> Plan:
        return Plan(repo, asked, place, tip, head, tuple(commits), made, files, ahead)

    if asked.action == MERGE:
        assert head is not None
        if git.is_ancestor(repo.path, head, tip):
            raise Refused(f"`{asked.target}`{where} has all of `{asked.source}` already")
        if git.is_ancestor(repo.path, tip, head):
            return become(head, ahead=True)
        tree, files = git.merged_tree(repo.path, tip, head)
        if files:
            return become(None, tuple(files))
        if not sign:  # only to look: no commit is made
            return become(tip)
        message = f"Merge branch '{asked.source}' into {asked.target}"
        return become(git.commit_merge(repo.path, tree, tip, head, message))
    if len(commits) > REPLAYED:
        raise Refused(f"{len(commits)} commits are too many to make again here: use a terminal")
    if asked.action == REBASE:
        assert head is not None
        if git.is_ancestor(repo.path, head, tip):
            raise Refused(f"`{asked.source}`{where} is on `{asked.target}` already")
        done = git.replay(repo.path, head, commits, sign)
        return become(None, done.files) if done.stopped else become(done.tip)
    if not commits:
        raise Refused(f"`{asked.target}`{where} has all of `{asked.source}` already")
    done = git.replay(repo.path, tip, commits, sign)
    if done.stopped:
        return replace(become(None, done.files), dropped=done.dropped)
    if done.tip == tip:
        raise Refused(f"`{asked.target}`{where} has those changes already")
    return become(done.tip)


# -- what refuses it -------------------------------------------------------------------------------


def _check(store: Store, plan: Plan) -> None:
    """Raises Refused when it can't be done now, with nothing changed."""
    if why := _in_use(store, plan):
        raise Refused(why)
    place, where, branch = plan.place, plan.repo.where, plan.asked.changes
    if place.path and (left := git.unfinished(place.path)):
        raise Refused(f"a {left[0]} on `{branch}`{where} is not finished: finish or abort it first")
    if why := _protected(plan):
        raise Refused(why)
    if place.path and (plan.files or plan.asked.action == REBASE):
        _clean(place.path, f"where `{branch}`{where} is checked out")
    if not plan.files:
        return
    conflicts = f"it conflicts in {unfinished.named(list(plan.files))}"
    if place.path is None and place.lead:
        raise Refused(
            f"{conflicts}, and the chat of `{branch}`{where} has no worktree now: send it a message"
            " first, which brings it back"
        )
    if place.path is None:
        checkout = plan.repo.path
        if left := git.unfinished(checkout):
            raise Refused(
                f"{conflicts}, and your checkout{where} has a {left[0]} to finish or abort first"
            )
        _clean(checkout, f"in your checkout{where}, where the conflicts are to be resolved")
    elif not place.yours and not place.lead:
        raise Refused(f"{conflicts}, and `{branch}`{where} is checked out in another worktree")


def _clean(path: Path, where: str) -> None:
    """Aborting could lose what isn't committed, and Git won't rebase over it."""
    if left := git.changed_files(path):
        verb = "is" if len(left) == 1 else "are"
        raise Refused(
            f"{unfinished.named(left)} {verb} not committed {where}: commit or discard first"
        )


def _in_use(store: Store, plan: Plan) -> str | None:
    """Who works in the worktree that has the branch, or waits for the owner there."""
    lead = plan.place.lead
    if lead is None:
        return None
    team = {lead.id, *access.descendants(store.list_agents(lead.project), lead.id)}
    active = [run.agent_id for run in store.active_runs() if run.agent_id in team]
    title, branch = lead.title or lead.name, plan.asked.changes
    if active:
        # A lead waits for its workers: the one at work is named.
        id_ = next((each for each in active if each != lead.id), lead.id)
        agent = store.get_agent(id_)
        name = agent.name if agent else id_
        return (
            f"{name} is working on `{branch}`{plan.repo.where}, in the worktree of “{title}”: wait"
            " until it is done, or stop it"
        )
    if task_workflow.chat_lead(store, lead.id) and steps.at_rest(store, lead.id) is None:
        return f"“{title}” is in the middle of its work on `{branch}`, or waits for you: let it end"
    return None


def _protected(plan: Plan) -> str | None:
    """Why the branch takes nothing directly; None: it does."""
    branch, where, remote = plan.asked.changes, plan.repo.where, plan.repo.remote
    try:
        if remote and not git.knows_default(plan.repo.path, remote):
            # Not cloned but added: the project's settings are read on the default branch.
            git.ask_default(plan.repo.path, remote, hosts.PUSH_SECONDS)
        settings, file = rules.settings(str(plan.repo.path))
    except (rules.RuleError, git.GitError) as exc:
        return f"whether `{branch}`{where} is protected can't be read: {exc}"
    if any(fnmatch.fnmatchcase(branch, each) for each in settings.protected_branches):
        return (
            f"`{branch}`{where} is protected (`protected_branches` in {file}): open a pull request"
        )
    if remote is None or plan.place.lead:
        return None
    # Nothing is pushed, so a host that can't say stops nothing: the push will be its to refuse.
    with contextlib.suppress(hosts.HostError, git.GitError, OSError):
        if hosts.protected(plan.repo.path, branch):
            return f"`{branch}`{where} is protected on its host: open a pull request"
    return None


# -- doing it --------------------------------------------------------------------------------------


def move(
    orch: Facade,
    project_name: str,
    action: str,
    source: str | None,
    target: str,
    repos: list[dict[str, Any]],
    commits: list[str] | None = None,
    proof: str | None = None,
) -> dict[str, Any]:
    """Do it in each of `repos`, [{name, tip, head}] as move_plan gave them: {moved: [{name,
    branch, commit, files, chat}]}. `commit`: what the branch is at now, null while `files`
    conflict; `chat`: the one whose worktree they are in, null for the owner's checkout. What can
    be refused is asked in every repository before the first one changes. `proof`: the owner's
    secret (owner.py)."""
    open_pr.owner_only(proof)
    asked = _asked(action, source, target, commits)
    project = orch.project(project_name)
    every = new_pull.repos_of(orch, project_name)
    seen = [(new_pull.one_of(every, name), tip, head) for name, tip, head in _seen(repos)]
    done: list[dict[str, Any]] = []
    try:
        chats = _chats(orch.store, project)
        leads = {
            lead.id: lead
            for repo, _, _ in seen
            if (lead := chats.get((repo.name, asked.changes))) is not None
        }
        with contextlib.ExitStack() as held:
            for id_ in sorted(leads):  # no delivery of theirs meanwhile
                held.enter_context(git_deliver.alone(id_, wait=False))
            plans = [_again(orch.store, project, repo, asked, chats, *ends) for repo, *ends in seen]
            for plan in plans:
                if why := _in_use(orch.store, plan):  # again: signing may take its time
                    raise Refused(why)
                done.append(_do(orch.store, plan))
    except git_deliver.Busy:
        raise OrchestratorError(open_pr.BUSY) from None
    except (Refused, git.GitError, OSError) as exc:
        names = ", ".join(each["name"] for each in done if each["name"])
        raise OrchestratorError(f"{exc}. Done before that: {names}" if done else str(exc)) from None
    finally:
        for lead in leads.values() if done else ():
            if owner_ := git_steps.tree_of(orch.store, lead):
                repo_trees.measure(orch.store, repo_trees.read(orch.store, owner_))
    return {"moved": done}


def _seen(repos: Any) -> list[tuple[str | None, str, str | None]]:
    if not isinstance(repos, list) or not repos:
        raise OrchestratorError("name at least one repository")
    found: dict[str | None, tuple[str | None, str, str | None]] = {}
    for each in repos:
        given = each if isinstance(each, dict) else {}
        name, tip, head = (given.get(key) for key in ("name", "tip", "head"))
        if not all(isinstance(id_, str) and git.is_commit(id_) for id_ in (tip, head or tip)):
            raise OrchestratorError("each repository needs the `tip` and the `head` seen")
        found[name] = (name, str(tip), head)
    return list(found.values())


def _again(
    store: Store,
    project: Project,
    repo: Repo,
    asked: Asked,
    chats: dict[tuple[str | None, str], Agent],
    tip: str,
    head: str | None,
) -> Plan:
    """The plan, made now and checked. Raises Refused, with nothing changed."""
    now = _ends(repo, asked)
    if now != (tip, head):
        moved = asked.changes if now[0] != tip else _other(asked)
        raise Refused(f"`{moved}`{repo.where} has moved since you looked: look again")
    place = _place(repo, asked.changes, chats)
    commits = _commits(repo, asked, tip, head, _work(store, project, repo))
    plan = _worked_out(repo, asked, place, tip, head, commits, sign=True)
    _check(store, plan)
    return plan


def _other(asked: Asked) -> str | None:
    return asked.target if asked.action == REBASE else asked.source


def _do(store: Store, plan: Plan) -> dict[str, Any]:
    branch, where, lead = plan.asked.changes, plan.repo.where, plan.place.lead
    files: list[str] = []
    if plan.made is None:
        files = _stop(plan)
    else:
        follow = git.replace_branch if plan.asked.action == REBASE else git.move_branch
        if not follow(plan.repo.path, branch, plan.tip, plan.made):
            raise Refused(f"`{branch}`{where} has moved since you looked: look again")
    commit = None if files else _tip(plan.repo, branch)
    if lead:
        git_steps.tell(store, lead, _said(plan, files, commit))
    here = lead.id if lead and files else None
    return {
        "name": plan.repo.name,
        "branch": branch,
        "commit": commit,
        "files": files,
        "chat": here,
    }


def _stop(plan: Plan) -> list[str]:
    """Have Git do what conflicts, up to there. [] when it didn't stop after all."""
    asked, checkout, back = plan.asked, plan.place.path, None
    if checkout is None:
        checkout = plan.repo.path
        back = git.head_branch(checkout)
        git.git(checkout, "switch", "--no-guess", asked.changes, timeout=git.MERGE_TIMEOUT)
    if asked.action == MERGE:
        message = f"Merge branch '{asked.source}' into {asked.target}"
        args = ("--no-edit", "-m", message, str(plan.head))
    elif asked.action == REBASE:
        args = ("--no-fork-point", "--no-autostash", "--no-rebase-merges", str(plan.head))
    else:  # it would stop at one that changes nothing there, too
        args = ("--allow-empty", *(each for each in plan.commits if each not in plan.dropped))
    try:
        return git.begin(checkout, asked.action, *args)
    except git.GitError:
        if back:
            with contextlib.suppress(git.GitError):
                git.git(checkout, "switch", "--no-guess", back, timeout=git.MERGE_TIMEOUT)
        raise


def _said(plan: Plan, files: list[str], commit: str | None) -> str:
    """The line in the chat whose branch it is."""
    asked, where = plan.asked, plan.repo.where
    n = len(plan.commits)
    what = {
        MERGE: f"merged `{asked.source}` into `{asked.target}`",
        REBASE: f"rebased `{asked.source}` onto `{asked.target}`",
        PICK: f"cherry-picked {n} {'commit' if n == 1 else 'commits'} onto `{asked.target}`",
    }[asked.action]
    if commit:
        return f"You {what}{where} ({commit[:12]})."
    return f"You {what}{where}, and it stopped at a conflict in {unfinished.named(files)}. Resolve it in Conflicts."
