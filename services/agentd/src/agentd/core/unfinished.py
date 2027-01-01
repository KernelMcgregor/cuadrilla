"""A merge that is unfinished in a chat's worktree, whoever began it (#736, core/conflicts.py), or a
rebase, a cherry-pick or a revert (#783, core/move.py), which counts as one throughout: its
files are neither work to check nor to commit, so what follows a turn waits (`holds`) until the
owner finishes or aborts it."""

from __future__ import annotations

from pathlib import Path

from .. import git, landing, repo_trees
from ..landing import Resolution
from ..models import Agent
from ..store import Store
from . import git_steps

FILES_NAMED = 5


def named(files: list[str]) -> str:
    more = f" and {len(files) - FILES_NAMED} more" if len(files) > FILES_NAMED else ""
    return ", ".join(f"`{path}`" for path in files[:FILES_NAMED]) + more


def trees(store: Store, lead: Agent) -> list[tuple[str, str]]:
    """The chat's worktrees with an unfinished merge, each with its repository's name, "" for the
    only one. Raises GitError."""
    owner = git_steps.tree_of(store, lead)
    if owner is None or not Path(owner.cwd).is_dir():
        return []
    project = store.get_project(lead.project or "")
    if project and project.git:
        places = [(owner.cwd, "")]
    else:
        places = [(str(tree.path), tree.name) for tree in repo_trees.read(store, owner)]
    return [each for each in places if Path(each[0]).is_dir() and git.unfinished(each[0])]


def merging(store: Store, lead: Agent) -> bool:
    """Whether a merge is unfinished in a worktree of the chat, whoever began it."""
    try:
        return bool(trees(store, lead))
    except git.GitError, OSError:
        return False


def holds(store: Store, lead: Agent) -> bool:
    """Whether a merge is unfinished in the chat's worktree: nothing in it is checked, committed or
    delivered then. The chat is told once per agent's turn on it."""
    try:
        merges = trees(store, lead)
        left = [path for tree, _ in merges for path in git.unmerged(tree) if _marked(tree, path)]
    except git.GitError, OSError:
        return False  # what follows says why it can't be read
    found = landing.resolution(store, lead.id)
    if not merges:
        if found is None:
            return False
        landing.forget_resolution(store, lead.id)
        if found.told:
            return False
        # Its last files may be of a merge that is no more: they are not committed unseen.
        text = "The merge ended while an agent was resolving it: look at what it left in Changes."
        git_steps.tell(store, lead, text, failed=True)
        return True
    if found is None:
        begun = git.unfinished(merges[0][0])
        text = (
            f"A {begun[0] if begun else 'merge'} is not finished in the chat's worktree: until you finish or abort it in"
            " Conflicts, nothing is checked or committed."
        )
        git_steps.tell(store, lead, text)
    elif not found.told:
        landing.told_resolution(store, lead.id)
        _tell_end(store, lead, found, left)
    return True


def _tell_end(store: Store, lead: Agent, found: Resolution, left: list[str]) -> None:
    run = store.get_run(found.run_id)
    if run is None or run.status != "done":
        text = "The agent did not finish resolving the conflicts: look at them in Conflicts."
        git_steps.tell(store, lead, text, failed=True)
    elif left:
        text = f"The agent left a conflict in {named(left)}: resolve it in Conflicts."
        git_steps.tell(store, lead, text)
    else:
        text = "The agent resolved the conflicts: review them in Conflicts, then finish the merge."
        git_steps.tell(store, lead, text)


def _marked(tree: str, path: str) -> bool:
    """Whether the file still has a conflict's marker."""
    file = Path(tree, path)
    try:
        if file.is_symlink() or not file.is_file():
            return False
        with file.open("rb") as lines:
            return any(line.startswith(b"<<<<<<< ") for line in lines)
    except OSError:
        return False
