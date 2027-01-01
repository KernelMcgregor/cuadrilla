"""A project's branch flow read and changed (branch_flow.py), and Release: one pull request from the
work branch into the release branch, in every repository where the first has something the other
lacks. The facade binds these functions.

Release goes by what is on the remote: it pushes nothing, so commits of the work branch that are only
here are counted and named, not released. One that is open already is shown, never a second.
What fails in one repository leaves the others' as they are."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from typing import Any

from .. import branch_flow, git, hosts, owner, repo_trees
from ..branch_flow import Flow
from ..errors import OrchestratorError
from ..redact import redact
from ..skill_lines import RELEASE_BRANCH, WORK_BRANCH
from .chats import Facade

COMMITS = 50  # named in a release's description
FIELDS = {"work": WORK_BRANCH, "release": RELEASE_BRANCH}


def _refs(flow: Flow) -> tuple[str, str] | None:
    """The work and the release branch as the remote has them; None: it lacks one."""
    if flow.remote is None or not flow.releases:
        return None
    env = git.own_env()
    refs = [f"refs/remotes/{flow.remote}/{each.branch}" for each in (flow.work, flow.release)]
    if any(git.resolve_commit(flow.repo, ref, env) is None for ref in refs):
        return None
    return refs[0], refs[1]


def _ahead(flow: Flow) -> int:
    """How many commits a release would bring, as last fetched; 0 when it would change no file: a
    release merged as one commit leaves the work branch's own out of the release branch. Raises
    GitError."""
    refs = _refs(flow)
    if refs is None:
        return 0
    trees = [
        git.git(flow.repo, "rev-parse", f"{ref}^{{tree}}", timeout=git.CHECK_TIMEOUT)
        for ref in refs
    ]
    if trees[0] == trees[1]:
        return 0
    args = ("rev-list", "--count", f"{refs[1]}..{refs[0]}", "--")
    return int(git.git(flow.repo, *args, timeout=git.CHECK_TIMEOUT))


def _unpushed(flow: Flow) -> int:
    """The commits of the work branch that only this machine has. Raises GitError."""
    name = flow.work.branch
    if flow.remote is None or name is None or not git.branch_exists(flow.repo, name):
        return 0
    args = ("rev-list", "--count", f"refs/heads/{name}", "--not", f"--remotes={flow.remote}", "--")
    return int(git.git(flow.repo, *args, timeout=git.CHECK_TIMEOUT))


def _view(flow: Flow, usual: set[str]) -> dict[str, Any]:
    try:
        ahead, unpushed = _ahead(flow), _unpushed(flow)
    except git.GitError, OSError:  # its branches can't be compared: nothing to offer
        ahead = unpushed = 0
    # A repository without the branch that the others work on, or without the one chosen for it.
    missing = flow.lacks or next(iter(sorted(usual - set(flow.branches))), None)
    return {
        "name": flow.name or None,
        "work": flow.work.to_dict(),
        "release": flow.release.to_dict(),
        "branches": list(flow.branches),
        "lacks": missing if missing != flow.work.branch else None,
        "ahead": ahead,
        "unpushed": unpushed,
    }


def project_branch_flow(orch: Facade, project_name: str) -> dict[str, Any]:
    """{project, repos, release_button, prefix, prefixes, protected}. `repos`: [{name, work, release,
    branches, lacks, ahead, unpushed}], `name` null for the only one; `work` and `release`:
    {branch, source: you | skill | default, skill: {skill, file, line, branch} or null}, `skill`
    what one says otherwise than you, which holds where `source` is `skill`; `lacks`: the work
    branch it was to have and doesn't; `ahead`: the commits a release would bring, as last
    fetched; `unpushed`: those of the work branch that are only here. `protected`: the release
    branches agents don't push to."""
    project = orch.project(project_name)
    found = branch_flow.flows(orch.store, project)
    usual = {each.work.branch for each in found if each.releases and each.work.branch}
    with ThreadPoolExecutor(max_workers=4) as pool:
        repos = list(
            pool.map(lambda flow: _view(flow, usual if not flow.releases else set()), found)
        )
    return {
        "project": project.name,
        "repos": repos,
        "release_button": branch_flow.release_button(orch.store, project.name),
        "prefix": repo_trees.prefix_of(orch.store, project.name),
        "prefixes": list(repo_trees.PREFIXES),
        "protected": sorted({name for each in found for name in branch_flow.protected(each)}),
    }


def set_branch_flow(
    orch: Facade, project_name: str, changes: dict[str, Any], proof: str | None = None
) -> dict[str, Any]:
    """Change the flow; returns project_branch_flow. `changes`: `repo` (null for the only one) with
    `work` and `release`, a branch it has or null for the default; `release_button`; `prefix`.
    `proof`: the owner's secret (owner.py): the release branch is protected from agents."""
    if not owner.confirmed(proof):
        raise OrchestratorError(f"only the owner changes the branch flow: {owner.IN_THE_APP}")
    project = orch.project(project_name)
    if unknown := changes.keys() - {"repo", *FIELDS, "release_button", "prefix"}:
        raise OrchestratorError(f"unknown: {', '.join(sorted(unknown))}")
    button, prefix = changes.get("release_button"), changes.get("prefix")
    if button is not None and not isinstance(button, bool):
        raise OrchestratorError("'release_button' is true or false")
    found = branch_flow.flows(orch.store, project)
    if prefix is not None:
        if prefix not in repo_trees.PREFIXES:
            raise OrchestratorError(f"'prefix' is one of: {', '.join(repo_trees.PREFIXES)}")
        folder = prefix.rstrip("/")  # git can't hold both `feature` and `feature/login`
        if taken := next((each for each in found if folder in each.branches), None):
            where = f" in {taken.name}" if taken.name else ""
            raise OrchestratorError(
                f"there is a branch `{folder}`{where}, so none can begin with `{prefix}`"
            )
    branches = {dial: changes[key] for key, dial in FIELDS.items() if key in changes}
    if branches:
        name = changes.get("repo") or ""
        flow = next((each for each in found if each.name == name), None)
        if flow is None:
            raise OrchestratorError(f"{project.name} holds no repository '{name}'")
        for each in branches.values():
            if each is not None and each not in flow.branches:
                raise OrchestratorError(f"there is no branch `{each}` to choose")
        branch_flow.choose(orch.store, project.name, name, branches)
    if button is not None or prefix is not None:
        branch_flow.set_options(orch.store, project.name, button, prefix)
    return project_branch_flow(orch, project.name)


# -- Release ---------------------------------------------------------------------------------


def release(orch: Facade, project_name: str) -> dict[str, Any]:
    """Open the release's pull request in each repository with something to release: {repos: [{name,
    work, release, commits, url, number, opened, error}]}. `opened`: false for one that was open
    already; `error`: why there is none. It needs no owner's secret, as Open PR needs none: it
    pushes and merges nothing. Raises OrchestratorError when nothing is to be
    released."""
    project = orch.project(project_name)
    found = [each for each in branch_flow.flows(orch.store, project) if each.releases]
    with ThreadPoolExecutor(max_workers=4) as pool:
        done = [each for each in pool.map(_release, found) if each is not None]
    if not done:
        raise OrchestratorError("there is nothing to release: no work branch is ahead")
    return {"repos": done}


def _release(flow: Flow) -> dict[str, Any] | None:
    """One repository's; None: it has nothing to release."""
    work, into = flow.work.branch or "", flow.release.branch or ""
    view: dict[str, Any] = {
        "name": flow.name or None,
        "work": work,
        "release": into,
        "commits": 0,
        "url": None,
        "number": None,
        "opened": False,
        "error": None,
    }
    if flow.remote is None:
        return {**view, "error": "it has no remote to open a pull request on"}
    try:
        for name in (work, into):  # as they are now, not as last fetched
            if git.remote_tip(flow.repo, flow.remote, name, hosts.PUSH_SECONDS) is None:
                return {**view, "error": f"`{name}` is not on {flow.remote}: push it first"}
            ref = f"+refs/heads/{name}:refs/remotes/{flow.remote}/{name}"
            args = ("fetch", "--quiet", "--no-tags", flow.remote, ref)
            git.git(flow.repo, *args, timeout=hosts.PUSH_SECONDS)
        commits = _ahead(flow)
        if not commits:
            return None
        view["commits"] = commits
        there = hosts.last_pull_request(flow.repo, work, into)
        if there is None or there.state != "OPEN":
            title = f"Release {work} into {into}"
            url = hosts.new_pull_request(flow.repo, work, into, title, _body(flow, commits))
            there = hosts.PullRequest(url, False, "OPEN", into)
            view["opened"] = True
        return {**view, "url": there.url, "number": there.number}
    except (hosts.HostError, git.GitError, OSError) as exc:
        return {**view, "error": str(exc)}


def _body(flow: Flow, commits: int) -> str:
    """The description: what the release brings, the newest first."""
    work, into = (f"refs/remotes/{flow.remote}/{each.branch}" for each in (flow.work, flow.release))
    args = ("log", "--no-merges", "--format=%s", f"--max-count={COMMITS}", f"{into}..{work}", "--")
    subjects = git.git(flow.repo, *args, timeout=git.CHECK_TIMEOUT).splitlines()
    lines = [f"- {subject}" for subject in subjects]
    if commits > COMMITS:
        lines.append(f"- and more: {commits} commits in all")
    return redact("\n".join(["## Commits", "", *lines]) + "\n")
