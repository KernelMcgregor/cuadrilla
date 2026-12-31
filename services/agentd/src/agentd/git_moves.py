"""Commits moved onto another branch without a checkout (core/quick_actions.py): what a cherry-pick
or a rebase would make is worked out on Git's objects alone, so a conflict is known before a file or
a branch is touched. Only `move` changes a branch.
"""

from __future__ import annotations

from pathlib import Path

from . import git
from .git import CHECK_TIMEOUT, MERGE_TIMEOUT, GitError


class Clash(GitError):
    """A commit and the branch it goes onto changed the same lines, of `files`."""

    def __init__(self, commit: str, files: list[str]) -> None:
        super().__init__(f"{commit[:9]} conflicts in {', '.join(files)}")
        self.commit = commit
        self.files = files


def missing(repo: str | Path, onto: str, tip: str) -> list[str]:
    """The commits of `tip` that `onto` lacks, the oldest first, as a rebase takes them: without
    merges, and without those whose change `onto` has already. Raises GitError."""
    pick = ("--reverse", "--topo-order", "--no-merges", "--cherry-pick", "--right-only")
    out = git.git(repo, "rev-list", *pick, f"{onto}...{tip}", "--", timeout=MERGE_TIMEOUT)
    return out.split()


def replay(repo: str | Path, commits: list[str], onto: str) -> str:
    """The commit that `onto` comes to with the change of each of `commits` on top, in their order,
    each with its author and message; one that changes nothing there is left out. Nothing points to
    it yet. Raises Clash, and GitError for a commit whose change is not against one parent."""
    tip = onto
    for commit in commits:
        parents = _show(repo, commit, "%P").split()
        if len(parents) != 1:
            kind = "a merge" if parents else "the first commit"
            raise GitError(f"{commit[:9]} is {kind}: it can't be moved")
        # The merge's base has to be the commit's parent. Said by a commit with the tip's files on
        # that parent, as `git merge-tree --merge-base` is only in Git 2.40 and later.
        stand_in = _bare(repo, f"{tip}^{{tree}}", parents[0])
        tree, files = git.merged_tree(repo, stand_in, commit)
        if files:
            raise Clash(commit, files)
        if tree == git.git(repo, "rev-parse", f"{tip}^{{tree}}", timeout=CHECK_TIMEOUT):
            continue
        name, email, date = _show(repo, commit, "%an%x00%ae%x00%ad").split("\0")
        author = {
            "GIT_AUTHOR_NAME": name,
            "GIT_AUTHOR_EMAIL": email,
            "GIT_AUTHOR_DATE": f"@{date}",
        }
        tip = git.new_commit(repo, tree, [tip], _show(repo, commit, "%B"), author)
    return tip


def _show(repo: str | Path, commit: str, form: str) -> str:
    args = ("log", "--no-walk", "--no-show-signature", "--date=raw", f"--format={form}", commit)
    return git.git(repo, *args, "--", timeout=CHECK_TIMEOUT, env=git.own_env())


def _bare(repo: str | Path, tree: str, parent: str) -> str:
    args = ("commit-tree", tree, "-p", parent, "-m", "stand-in")
    return git.git(repo, *args, timeout=CHECK_TIMEOUT, env=git.own_env())


def in_the_way(checkout: str | Path, to: str) -> list[str]:
    """The files with changes in the checkout, new ones included, that also differ between its commit
    and `to`, a commit or a tree: Git would refuse to go there. Raises GitError."""
    args = ("diff", "--name-only", "--no-renames", "--no-ext-diff", "-z", "HEAD", to, "--")
    between = git.git(checkout, *args, timeout=CHECK_TIMEOUT, env=git.own_env()).split("\0")
    return sorted(set(git.status_paths(checkout, git.view_env(checkout))) & set(between) - {""})


def move(repo: str | Path, branch: str, old: str, new: str) -> bool:
    """Move `branch` from the commit `old` to `new`, which need not have it in its history: in the
    worktree that has it checked out with its files, whose other changes stay, else its ref alone.
    False when the branch is no longer at `old`. Raises GitError where a change is in the way."""
    where = git.checked_out(repo, branch)
    if where is None:
        args = ("update-ref", f"refs/heads/{branch}", new)
        try:
            git.git(repo, *args, old, timeout=CHECK_TIMEOUT)
        except GitError:
            if git.resolve_commit(repo, f"refs/heads/{branch}", git.own_env()) == old:
                raise
            return False
        return True
    if git.git(where, "rev-parse", "HEAD", timeout=CHECK_TIMEOUT) != old:
        return False
    git.git(where, "reset", "--quiet", "--keep", new, timeout=MERGE_TIMEOUT)
    return True
