"""A project's branch flow (#784; tables `branch_flows`, `branch_flow_options`): in each repository
the work branch, where chats start and land, and the release branch, which Release
(core/branch_flow.py) opens a pull request into.

Like the automation profile it is the owner's, kept here and never in the repository. What applies:

- the branch a skill of the project names (skill_lines.py), unless the owner's profile wins over
  that skill there (automation.overrule);
- else the one the owner chose;
- else, for the work branch, `next` where there is one, and the default branch; for the release
  branch `main` or `master`, and the default branch.

A branch the repository doesn't have counts for nothing: the next one down holds, so a repository
without `develop` goes on with its default branch. A release branch of its own is protected:
agents don't push to it and cuadrilla merges nothing into it by itself, and no skill lifts that. Where chats land straight
into the release branch there is none to protect.
"""

from __future__ import annotations

import contextlib
from collections.abc import Iterable
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

from . import automation, git, landing, repo_trees
from .models import Project
from .skill_lines import RELEASE_BRANCH, WORK_BRANCH, SkillDial
from .store import Store

YOU, SKILL, DEFAULT = "you", "skill", "default"  # who chose a branch
USUAL_WORK = ("next",)
USUAL_RELEASE = ("main", "master")
MATTERS = {  # what each is about, as an agent is told
    WORK_BRANCH: "the branch that work starts from and goes into",
    RELEASE_BRANCH: "the branch that releases go into",
}


@dataclass(frozen=True)
class Choice:
    """The branch that applies; None: the repository has none yet. `skill`: what a skill says
    otherwise than the owner, whether it holds (`source` SKILL) or not; `own`: the branch without
    it."""

    branch: str | None
    source: str
    skill: SkillDial | None = None
    own: str | None = None

    def to_dict(self) -> dict[str, Any]:
        said = self.skill and {
            "skill": self.skill.skill,
            "file": self.skill.file,
            "line": self.skill.line,
            "branch": self.skill.value,
        }
        return {"branch": self.branch, "source": self.source, "skill": said}


@dataclass(frozen=True)
class Flow:
    """One repository's. `name`: '' for a project's only one; `branches`: those it has, here or on
    its remote, without the chats'; `lacks`: the chosen work branch, when it isn't one of them."""

    repo: Path
    name: str
    remote: str | None
    branches: tuple[str, ...]
    work: Choice
    release: Choice
    lacks: str | None = None

    @property
    def releases(self) -> bool:
        """Whether work reaches the release branch by a release, and not as it lands."""
        ends = self.work.branch, self.release.branch
        return None not in ends and ends[0] != ends[1]


# -- what the owner chose --------------------------------------------------------------------


def chosen(store: Store, project: str) -> dict[str, tuple[str | None, str | None]]:
    """{repository: (work, release)}, None where nothing was chosen."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT repo, work, release FROM branch_flows WHERE project = ?", (project,)
        ).fetchall()
    return {row["repo"]: (row["work"], row["release"]) for row in rows}


def choose(store: Store, project: str, repo: str, changes: dict[str, str | None]) -> None:
    """Keep the branches of `changes`, {WORK_BRANCH or RELEASE_BRANCH: name}; None takes one back."""
    with store.transaction() as conn:
        row = conn.execute(
            "SELECT work, release FROM branch_flows WHERE project = ? AND repo = ?", (project, repo)
        ).fetchone()
        work = changes.get(WORK_BRANCH, row["work"] if row else None)
        release = changes.get(RELEASE_BRANCH, row["release"] if row else None)
        conn.execute(
            "INSERT OR REPLACE INTO branch_flows (project, repo, work, release)"
            " VALUES (?, ?, ?, ?)",
            (project, repo, work, release),
        )


def release_button(store: Store, project: str) -> bool:
    """Whether the app offers Release when there is something to release: unless turned off."""
    with store.connection() as conn:
        row = conn.execute(
            "SELECT release_button FROM branch_flow_options WHERE project = ?", (project,)
        ).fetchone()
    return row is None or row["release_button"] != 0


def set_options(
    store: Store, project: str, button: bool | None = None, prefix: str | None = None
) -> None:
    """Whether there is a Release button, and what the chats' branches begin with; None leaves one
    as it is. A chat that has its branch keeps it."""
    with store.transaction() as conn:
        conn.execute("INSERT OR IGNORE INTO branch_flow_options (project) VALUES (?)", (project,))
        if button is not None:
            conn.execute(
                "UPDATE branch_flow_options SET release_button = ? WHERE project = ?",
                (int(button), project),
            )
        if prefix is not None:
            conn.execute(
                "UPDATE branch_flow_options SET prefix = ? WHERE project = ?", (prefix, project)
            )


# -- what applies ----------------------------------------------------------------------------


def repositories(project: Project) -> list[tuple[str, Path]]:
    """The project's repositories by name, '' for its only one."""
    if project.git:
        return [("", Path(project.path))]
    return [(repo.name, repo) for repo in repo_trees.sources(project)]


def flows(store: Store, project: Project) -> list[Flow]:
    """The flow of each of the project's repositories. One that can't be read has no branches."""
    return _flows(store, project, repositories(project))


def flow_of(store: Store, project: Project, repo: str | Path) -> Flow:
    """The flow of the repository at this path."""
    return _flows(store, project, [("" if project.git else Path(repo).name, Path(repo))])[0]


def _flows(store: Store, project: Project, repos: list[tuple[str, Path]]) -> list[Flow]:
    owner = chosen(store, project.name)
    said = [
        each
        for each in automation.skills_of(store, project.name)
        if each.dial in (WORK_BRANCH, RELEASE_BRANCH)
    ]
    overruled = automation.overruled(store, project.name)
    chats = repo_trees.chat_branches(store, project.name)
    names = [name for name, _ in repositories(project)]
    return [
        _flow(project, name, repo, owner.get(name, (None, None)), _own(said, name, names), overruled, chats)
        for name, repo in repos
    ]  # fmt: skip


def _own(said: Iterable[SkillDial], name: str, names: list[str]) -> list[SkillDial]:
    """What the skills say on this repository: its own first, then the folder's."""
    inside = [each for each in said if name and each.file.startswith(f"{name}/")]
    others = tuple(f"{each}/" for each in names if each)
    return [*inside, *(each for each in said if not each.file.startswith(others))]


def _flow(
    project: Project,
    name: str,
    repo: Path,
    owner: tuple[str | None, str | None],
    said: list[SkillDial],
    overruled: frozenset[tuple[str, str]],
    chats: set[str],
) -> Flow:
    remote, there = None, set()
    with contextlib.suppress(git.GitError, OSError):  # several remotes and no `origin`: none
        remote = git.remote_of(repo)
    with contextlib.suppress(git.GitError, OSError):
        there = git.branch_names(repo, remote)
    usual = _default(project, repo, remote, there)

    def choice(dial: str, own: str | None, before: tuple[str, ...]) -> Choice:
        own = own if own in there else None
        falls = next((each for each in before if each in there), usual)
        mine = Choice(own or falls, YOU if own else DEFAULT, own=own or falls)
        lost = None  # the first skill the owner's branch wins over
        for each in said:
            if each.dial != dial or each.value not in there or each.value == mine.branch:
                continue
            if (each.dial, each.file) not in overruled:
                return Choice(each.value, SKILL, each, mine.branch)
            lost = lost or each
        return replace(mine, skill=lost)

    work = choice(WORK_BRANCH, owner[0], USUAL_WORK)
    release = choice(RELEASE_BRANCH, owner[1], USUAL_RELEASE)
    offered = {each for each in there if each not in chats and not repo_trees.is_agents(each)}
    lacks = owner[0] if owner[0] and owner[0] not in there else None
    return Flow(repo, name, remote, tuple(sorted(offered)), work, release, lacks)


def _default(project: Project, repo: Path, remote: str | None, there: set[str]) -> str | None:
    """The repository's default branch, else what its chats started from before there was a flow:
    the branch the project was added on, or the one checked out."""
    if remote:
        with contextlib.suppress(git.GitError):
            return git.default_branch(repo).removeprefix(f"{remote}/")
    if project.git and project.base_branch in there:
        return project.base_branch
    return git.head_branch(repo)


def start_ref(store: Store, project: Project, repo: str | Path) -> str | None:
    """What a new chat's branch in the repository starts from: its work branch, the remote's when
    that has all of the one here and more. Of two that have parted it is the one here, so that no
    commit of the owner's is left out without a word; Land then says to pull first. None: not known, so the caller's own way holds."""
    flow = flow_of(store, project, repo)
    if flow.work.branch is None:
        return None
    name = flow.work.branch
    try:
        ref = landing.ref_in(str(repo), flow.remote, name)
        if ref in (None, name) or not git.branch_exists(repo, name, git.CHECK_TIMEOUT):
            return ref
        behind = git.is_ancestor(repo, f"refs/heads/{name}", f"refs/remotes/{ref}")
        return ref if behind else name
    except git.GitError, OSError:
        return None


def protected(flow: Flow) -> tuple[str, ...]:
    """The branches that agents don't push to and nothing is merged into by itself: the release
    branch, and the owner's own also where a skill names another, which can add one and take none
    away."""
    ends = (flow.work.branch, flow.release.branch), (flow.work.own, flow.release.own)
    return tuple(dict.fromkeys(into for work, into in ends if work and into and work != into))


def protected_in(store: Store, project: Project) -> list[str]:
    """Those of all the project's repositories, by name."""
    return sorted({name for each in flows(store, project) for name in protected(each)})


def overruled_lines(store: Store, project: Project) -> list[str]:
    """What the project's agents are told of the skills that the owner's branches win over."""
    found = dict.fromkeys(
        (choice.skill.skill, choice.skill.dial)
        for each in flows(store, project)
        for choice in (each.work, each.release)
        if choice.skill and choice.source != SKILL
    )
    return [
        f"- Skills: do not follow the `{skill}` skill on {MATTERS[dial]}. The owner's settings"
        " hold instead."
        for skill, dial in found
    ]
