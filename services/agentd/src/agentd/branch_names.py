"""The names of the agents' branches and worktree folders, for people to read.

A chat's branch says what the chat is about, in up to WORDS words of its title:
`orch/show-odds-every-source`. An agent of the chat with a branch of its own adds its name:
`orch/show-odds-every-source--home-strip`. The mark between them is `--`, which no name made here
holds by itself: with a `/`, git could not hold both branches, as a branch cannot also be the
folder of another one. The worktree's folder has the branch's name without `orch/`. A name that
is taken gets `-2`, `-3`. The owner can have new branches begin with `feature/` instead of `orch/`
(branch_flow.py); a name is free only when it is under both.

An agent outside a chat keeps `orch/<agent id>`, and so does every agent from before there were
such names: a branch and a folder are stored with the agent, never worked out again."""

from __future__ import annotations

import contextlib
import fcntl
import itertools
import os
import re
import unicodedata
from collections.abc import Callable, Iterator
from pathlib import Path

from . import config, copies, git, record, repo_trees, task_workflow, workflows
from .agent_names import JOINING
from .models import Agent, Project
from .store import Store

WORDS, CHARS = 5, 40  # of a title or an agent's name
OWN = "--"  # between the chat's name and an agent's own
NO_WORDS = "chat"  # a title without a letter or digit that a branch can have
RENAMED = "The chat's branch is now `{branch}`, after its title."


@contextlib.contextmanager
def lock() -> Iterator[None]:
    """Hold from choosing a name until it is stored: agents start side by side, in processes of
    their own. Not reentrant."""
    with open(config.runtime_dir() / "branch-names.lock", "w") as file:
        fcntl.flock(file, fcntl.LOCK_EX)
        yield


def prefix_of(store: Store, project: Project) -> str:
    """What the names of the project's new branches begin with: `orch/`, or the owner's choice."""
    return repo_trees.prefix_of(store, project.name)


def words(text: str) -> str:
    """The first words of the text that say something, as a part of a branch's name; "" when it
    has none in letters a branch gets here (a-z and digits, accents dropped)."""
    plain = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().lower()
    found = re.findall(r"[a-z0-9]+", plain.replace("'", ""))
    name = ""
    for word in ([word for word in found if word not in JOINING] or found)[:WORDS]:
        longer = f"{name}-{word}" if name else word[:CHARS]
        if len(longer) > CHARS:
            break
        name = longer
    return name


class Names:
    """Free names for the new agents of one chat, or for a new chat (`lead` None). The caller
    holds `lock` until the agents are stored."""

    def __init__(self, store: Store, project: Project, lead: Agent | None = None) -> None:
        self.store, self.project, self.lead = store, project, lead
        self.taken = _taken(store, project)
        self.chat: str | None = None  # the chat's name, once an agent of it has one

    def of_chat(self, title: str) -> str:
        """A name for a chat, which no other chat's branch begins with either."""
        base = words(title) or NO_WORDS
        return self._free(base, lambda name: any(t.startswith(name + OWN) for t in self.taken))

    def of_agent(self, parent: Agent, name: str) -> str:
        """The name of a new agent that `parent` starts in the chat, with a tree of its own: the
        chat's own when its agents share one and none has it yet, else one below it."""
        assert self.lead is not None and self.lead.title is not None
        if self.chat is None:
            known = self._known()
            self.chat = known or self.of_chat(self.lead.title)
            if self._shared(parent):
                return self._free(self.chat) if known else self.chat
        return self._free(f"{self.chat}{OWN}{words(name) or 'agent'}")

    def _shared(self, parent: Agent) -> bool:
        """Whether the new tree is the one the chat's agents share from then on."""
        assert self.lead is not None
        if task_workflow.lead_of(self.store, parent) != self.lead:
            return False  # a lead inside the chat has a task, and a tree, of its own
        try:
            workflow = task_workflow.of_lead(self.store, self.lead, self.project.path)
        except workflows.WorkflowError:
            return False
        return task_workflow.shares(
            self.store, self.lead, workflow
        ) and not task_workflow.worktree_owners(self.store, self.lead, self.project.path)

    def _known(self) -> str | None:
        """The chat's name as its agents have it: from the branch they share, else from that of
        one with its own."""
        assert self.lead is not None
        if self.lead.owns_worktree:
            return name_of(self.store, self.lead).partition(OWN)[0]
        shared = task_workflow.worktree_owners(self.store, self.lead, self.project.path)
        if shared:
            return name_of(self.store, shared[0]).partition(OWN)[0]
        below = {self.lead.id}
        for agent in self.store.list_agents(self.project.name):  # a parent before its agents
            if agent.id not in below and agent.parent_id not in below:
                continue
            below.add(agent.id)
            if agent.owns_worktree and OWN in (name := name_of(self.store, agent)):
                return name.partition(OWN)[0]
        return None

    def _free(self, base: str, refused: Callable[[str], bool] = lambda name: False) -> str:
        """`base`, or with the first number that makes it free; it is taken from now on."""
        for number in itertools.count(1):
            name = base if number == 1 else f"{base}-{number}"
            if name in self.taken or refused(name):
                continue
            if any(each.startswith(f"{name}/") for each in self.taken):  # git refuses it
                continue
            self.taken.add(name)
            return name
        raise AssertionError("unreachable")


def _taken(store: Store, project: Project) -> set[str]:
    """The names in use: by the project's agents, archived ones too, by a branch in its
    repositories or on their remotes as last fetched, and by a folder of its worktrees."""
    taken = set()
    for agent in store.list_agents(project.name):
        if agent.owns_worktree:
            taken |= {repo_trees.bare(agent.branch or ""), Path(agent.cwd).name}
    for trees in repo_trees.of_project(store, project.name).values():
        taken |= {repo_trees.bare(tree.branch) for tree in trees}
    for repo in [Path(project.path)] if project.git else repo_trees.sources(project):
        with contextlib.suppress(git.GitError, OSError):  # one that can't be read has no say
            for prefix in repo_trees.PREFIXES:
                taken |= {repo_trees.bare(name) for name in git.branches_under(repo, prefix)}
    with contextlib.suppress(OSError):
        taken |= set(os.listdir(config.worktrees_dir(project.name)))
    return {name.lower() for name in taken if name}  # a disk may not tell `A` from `a`


def name_of(store: Store, owner: Agent) -> str:
    """The name of the agent's branch, without the prefix: of a copy, that of its branch in the
    folder's repositories, else its folder's."""
    return repo_trees.bare(branch_of(store, owner))


def branch_of(store: Store, owner: Agent) -> str:
    """The agent's branch: of a copy, the one it has in the folder's repositories."""
    if owner.branch:
        return owner.branch
    trees = repo_trees.of_project(store, owner.project or "").get(owner.id)
    return trees[0].branch if trees else repo_trees.branch_of(owner)


def for_new(
    store: Store,
    project: Project,
    parent: Agent | None,
    agent_id: str,
    name: str,
    title: str | None,
) -> str:
    """The name of the branch and the folder of a new agent with a tree of its own. The caller
    holds `lock` until the agent is stored."""
    if parent is None:
        return Names(store, project).of_chat(title) if title is not None else agent_id
    lead = task_workflow.chat_lead(store, parent.id)
    if lead is None or lead.title is None or lead.project != project.name:
        return agent_id
    return Names(store, project, lead).of_agent(parent, name)


def follow_title(store: Store, chat_id: str) -> str | None:
    """Rename a chat's branch in the repositories of its folder after the title it has now, if
    they still have the name they were made with and nothing was changed in them. They are made
    as the chat's first turn starts, mostly before its title is summed up (core/chat_titles.py);
    whichever comes second calls this. The folder keeps its name: the turn runs in it. Returns
    the new branch, None when nothing changed. Raises GitError, CopyError or OSError, with the
    old name kept."""
    owner = store.get_agent(chat_id)
    project = store.get_project(owner.project) if owner and owner.project else None
    if owner is None or project is None or not owner.owns_copy or owner.title is None:
        return None
    copy = copies.of(project.name, owner.id, owner.cwd)
    if not copy.made:
        return None  # its first turn calls this
    made_as = Path(owner.cwd).name
    with copies.locked(copy), lock():
        trees = repo_trees.read(store, owner)
        if not trees or any(repo_trees.bare(tree.branch) != made_as for tree in trees):
            return None
        wanted = words(owner.title) or NO_WORDS
        if re.fullmatch(rf"{re.escape(wanted)}(-\d+)?", made_as):
            return None
        if any(not tree.path.is_dir() or repo_trees.touched(tree) for tree in trees):
            return None
        old = trees[0].branch
        branch = old.removesuffix(repo_trees.bare(old)) + Names(store, project).of_chat(owner.title)
        repo_trees.rename(store, owner, trees, branch)
    return branch


def note_renamed(store: Store, chat_id: str, branch: str) -> None:
    """Say so in the chat, where an earlier line names the branch as it was."""
    with store.transaction() as conn:
        record.chat_note(conn, chat_id, RENAMED.format(branch=branch))
