"""Git plumbing: repository checks and worktree lifecycle."""

from __future__ import annotations

import contextlib
import fcntl
import os
import re
import selectors
import shutil
import signal
import subprocess
import tempfile
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path


class GitError(RuntimeError):
    pass


KILL_GRACE = 1.0  # seconds a killed git gets to close its pipes before it is left behind


def _run(
    repo: str | Path,
    args: tuple[str, ...],
    timeout: float | None,
    env: dict[str, str] | None = None,
    lenient: bool = False,
) -> tuple[int, str, str]:
    """Run git; returns (exit code, stdout, stderr). With `timeout` it really returns within
    about timeout + KILL_GRACE: git runs in a process group of its own, which is killed on
    timeout (hooks and helpers too), and a process that still holds the pipes (stuck in
    the kernel, or moved to another session) is left behind. Raises GitError on timeout.
    `env`: git's environment (None: this process's). `lenient`: the output read as UTF-8
    with invalid bytes replaced (else in the locale's encoding, strictly)."""
    if timeout is not None and timeout <= 0:
        raise GitError(f"git {' '.join(args)}: no time left")
    proc = subprocess.Popen(
        ["git", "-C", str(repo), *args],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8" if lenient else None,
        errors="replace" if lenient else None,
        start_new_session=timeout is not None,
        env=env,
    )
    try:
        out, err = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.killpg(proc.pid, signal.SIGKILL)
        with contextlib.suppress(subprocess.TimeoutExpired):
            proc.communicate(timeout=KILL_GRACE)
        raise GitError(f"git {' '.join(args)}: no answer within {timeout:g} s") from None
    return proc.returncode, out, err


def git(
    repo: str | Path, *args: str, timeout: float | None = None, env: dict[str, str] | None = None
) -> str:
    code, out, err = _run(repo, args, timeout, env)
    if code != 0:
        raise GitError(f"git {' '.join(args)}: {err.strip() or out.strip()}")
    return out.strip()


def repo_root(path: str | Path) -> Path:
    return Path(git(path, "rev-parse", "--show-toplevel"))


def repository_of(folder: str | Path) -> Path | None:
    """The top directory of the repository the folder is in; None: it is in none. Raises
    GitError when git cannot tell (e.g. it does not trust the repository's owner)."""
    env = own_env() | {"LC_ALL": "C"}  # its reason is read
    try:
        code, out, err = _run(folder, ("rev-parse", "--show-toplevel"), CHECK_TIMEOUT, env)
    except OSError as exc:
        raise GitError(f"git could not be run: {exc}") from None
    if code == 0:
        return Path(out.strip())
    if "not a git repository" in err.lower():
        return None
    raise GitError(err.strip() or "git rev-parse failed")


def repositories_in(folder: str | Path) -> list[Path]:
    """The repositories one level down in a folder that is in none itself, by name, as VS Code
    finds them (ADR 0019): its directories with a `.git`, a directory or, for a worktree or a
    submodule, a file. Reads the disk only; none in a folder that is gone or
    can't be read (`refused` tells)."""
    try:
        names = sorted(os.listdir(folder))
    except OSError:
        return []
    return [
        Path(folder, name)
        for name in names
        if name != "node_modules" and os.path.exists(Path(folder, name, ".git"))
    ]


def refused(folder: str | Path) -> bool:
    """Whether the system doesn't let this process list the folder: its permissions, or macOS's
    privacy settings. What it holds is then not known, which is not the same as nothing."""
    try:
        with os.scandir(folder):
            return False
    except PermissionError:
        return True
    except OSError:
        return False


def head_branch(repo: str | Path) -> str | None:
    """The branch checked out in `repo`, read from its files, mostly without running git:
    for what is read again and again. None: a detached head, or one that can't be read."""
    dot = Path(repo, ".git")
    try:
        if dot.is_file():
            dot = Path(repo, dot.read_text(encoding="utf-8").strip().removeprefix("gitdir: "))
        head = (dot / "HEAD").read_text(encoding="utf-8").strip()
        name = head.removeprefix("ref: refs/heads/")
        if name == ".invalid":  # its references are in another format (reftable)
            ref = ("symbolic-ref", "--quiet", "--short", "HEAD")
            code, name, _ = _run(repo, ref, CHECK_TIMEOUT, own_env())
            return name.strip() if code == 0 else None
    except OSError, ValueError, GitError:  # ValueError: not text, or no path
        return None
    return None if name == head else name


def current_branch(repo: str | Path) -> str:
    # symbolic-ref also answers in a repository that has no commit yet.
    return git(repo, "symbolic-ref", "--short", "HEAD")


def remote_of(repo: str | Path, env: dict[str, str] | None = None) -> str | None:
    """The repository's remote: `origin`, else its only one; None without a remote. Raises
    GitError when it has several and none is `origin`."""
    found = git(repo, "remote", timeout=CHECK_TIMEOUT, env=env).split()
    if not found or "origin" in found:
        return "origin" if found else None
    if len(found) > 1:
        raise GitError(f"{repo} has several remotes and none is `origin`")
    return found[0]


def default_branch(repo: str | Path, env: dict[str, str] | None = None) -> str:
    """The repository's default branch: its remote's (remote_of), as `origin/main`; with no
    remote, the branch checked out in `repo`. Raises GitError."""
    remote = remote_of(repo, env)
    if remote is None:
        try:
            return git(repo, "symbolic-ref", "--short", "HEAD", timeout=CHECK_TIMEOUT, env=env)
        except GitError:
            raise GitError(f"{repo} has no remote and no branch checked out") from None
    head = f"refs/remotes/{remote}/HEAD"
    code, out, _ = _run(repo, ("symbolic-ref", "--short", head), CHECK_TIMEOUT, env)
    if code != 0 or not out.strip():
        raise GitError(
            f"the default branch of `{remote}` is not known: run `git remote set-head {remote}"
            " --auto` in the project"
        )
    return out.strip()


def knows_default(repo: str | Path, remote: str) -> bool:
    """Whether the remote's default branch is known here (default_branch)."""
    ref = ("symbolic-ref", "--quiet", f"refs/remotes/{remote}/HEAD")
    return _run(repo, ref, CHECK_TIMEOUT, own_env())[0] == 0


def ask_default(repo: str | Path, remote: str, seconds: float) -> None:
    """Ask the remote for its default branch, and keep it. Raises GitError."""
    git(repo, "remote", "set-head", remote, "--auto", timeout=seconds, env=own_env())


def has_commits(repo: str | Path) -> bool:
    proc = subprocess.run(
        ["git", "-C", str(repo), "rev-parse", "--verify", "--quiet", "HEAD"], capture_output=True
    )
    return proc.returncode == 0


def ensure_initial_commit(repo: str | Path) -> bool:
    """A worktree needs a commit to branch from; give a brand-new repository an empty one.

    Returns True when the commit was created. Files in the checkout are left untouched
    and uncommitted.
    """
    if has_commits(repo):
        return False
    # Agents start in parallel, each in its own process: only one may create the commit.
    with open(Path(git(repo, "rev-parse", "--absolute-git-dir")) / "orch-init.lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if has_commits(repo):
            return False
        git(repo, "commit", "--allow-empty", "-m", "Initial commit")
    return True


def common_dir(path: str | Path) -> Path:
    """The shared .git directory; a worktree's commits are written there."""
    return Path(git(path, "rev-parse", "--path-format=absolute", "--git-common-dir"))


def git_dir(path: str | Path) -> Path:
    """The directory of git's own files for this checkout: a worktree has one in `common_dir`,
    which goes when the worktree does. Raises GitError."""
    return Path(git(path, "rev-parse", "--absolute-git-dir", timeout=CHECK_TIMEOUT))


def branch_exists(repo: str | Path, branch: str, timeout: float | None = None) -> bool:
    args = ("rev-parse", "--verify", "--quiet", f"refs/heads/{branch}")
    return _run(repo, args, timeout)[0] == 0


def branches_under(repo: str | Path, prefix: str) -> list[str]:
    """The branches whose names begin with `prefix` (`orch/`), here and on the remotes as last
    fetched, each without its remote's name. Raises GitError."""
    where = (f"refs/heads/{prefix}**", f"refs/remotes/*/{prefix}**")
    args = ("for-each-ref", "--format=%(refname)", *where)
    refs = git(repo, *args, timeout=CHECK_TIMEOUT, env=own_env()).splitlines()
    return [ref.split("/", 2 if ref.startswith("refs/heads/") else 3)[-1] for ref in refs]


def branch_names(repo: str | Path, remote: str | None) -> set[str]:
    """The names of the branches here and, as last fetched, on the remote. Raises GitError."""
    tops = ["refs/heads/", *([f"refs/remotes/{remote}/"] if remote else [])]
    args = ("for-each-ref", "--format=%(refname)", *tops)
    refs = git(repo, *args, timeout=CHECK_TIMEOUT, env=own_env()).splitlines()
    names = {ref.removeprefix(top) for ref in refs for top in tops if ref.startswith(top)}
    return names - {"HEAD"}


def add_worktree(repo: str | Path, path: str | Path, branch: str, base_ref: str) -> None:
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    if branch_exists(repo, branch):
        git(repo, "worktree", "add", str(path), branch)
    else:
        # From a remote's branch it would track that one, and a plain `git push` go there.
        git(repo, "worktree", "add", "--no-track", "-b", branch, str(path), base_ref)


def remove_worktree(repo: str | Path, path: str | Path, branch: str | None = None) -> None:
    if Path(path).exists():
        git(repo, "worktree", "remove", "--force", str(path))
    git(repo, "worktree", "prune")
    if branch and branch_exists(repo, branch):
        git(repo, "branch", "-D", branch)


MERGE_TIMEOUT = 300.0  # seconds: the project's own merge and commit hooks may run


def merge(worktree: str | Path, branch: str, message: str) -> list[str]:
    """Merge `branch` into the branch checked out in `worktree`: [] once it is merged (or was
    already), else the files both changed in ways git cannot join, and the merge is undone.
    Raises GitError when it could not be tried, such as with a merge left unfinished there."""
    return merge_commit(worktree, f"refs/heads/{branch}", message)


def merge_commit(worktree: str | Path, commit: str, message: str) -> list[str]:
    """`merge`, of a commit or any ref."""
    env = own_env()
    if (
        _run(worktree, ("rev-parse", "--quiet", "--verify", "MERGE_HEAD"), CHECK_TIMEOUT, env)[0]
        == 0
    ):
        raise GitError(f"a merge is not finished in {worktree}")
    args = ("merge", "--no-edit", "-m", message, commit)
    code, out, err = _run(worktree, args, MERGE_TIMEOUT, env)
    if code == 0:
        return []
    files = git(worktree, "diff", "--name-only", "--diff-filter=U", timeout=CHECK_TIMEOUT, env=env)
    if not files:
        raise GitError(f"git merge {commit}: {err.strip() or out.strip()}")
    git(worktree, "merge", "--abort", timeout=CHECK_TIMEOUT, env=env)
    return files.splitlines()


def merging(worktree: str | Path) -> str | None:
    """The commit that an unfinished merge there merges in; None: no merge is unfinished. Raises
    GitError only when git gives no answer in time."""
    args = ("rev-parse", "--quiet", "--verify", "MERGE_HEAD")
    code, out, _ = _run(worktree, args, CHECK_TIMEOUT, own_env())
    return out.strip() if code == 0 else None


UNFINISHED = {
    "MERGE_HEAD": "merge",
    "CHERRY_PICK_HEAD": "cherry-pick",
    "REVERT_HEAD": "revert",
}


def unfinished(worktree: str | Path) -> tuple[str, str] | None:
    """What Git left unfinished there, and the commit that it brings in: `merge`, `cherry-pick`,
    `revert` or `rebase`. In a rebase the commit is the one being replayed. None: nothing is.
    Raises GitError only when git gives no answer in time."""
    env = own_env()
    # A rebase first: what it replays may be a cherry-pick too.
    for name in ("rebase-merge", "rebase-apply"):
        path = ("rev-parse", "--path-format=absolute", "--git-path", name)
        code, out, _ = _run(worktree, path, CHECK_TIMEOUT, env)
        if code == 0 and Path(out.strip()).is_dir():
            return "rebase", _ref(worktree, "REBASE_HEAD", env) or ""
    for name, what in UNFINISHED.items():
        if commit := _ref(worktree, name, env):
            return what, commit
    return None


def _ref(worktree: str | Path, name: str, env: dict[str, str]) -> str | None:
    code, out, _ = _run(worktree, ("rev-parse", "--quiet", "--verify", name), CHECK_TIMEOUT, env)
    return out.strip() if code == 0 else None


def unmerged(worktree: str | Path) -> list[str]:
    """The files in conflict that are not marked resolved (staged) yet. Raises GitError."""
    args = ("diff", "--name-only", "--diff-filter=U", "-z")
    found = git(worktree, *args, timeout=CHECK_TIMEOUT, env=own_env())
    return [path for path in found.split("\0") if path]


def begin_merge(worktree: str | Path, commit: str, message: str) -> list[str]:
    """Merge `commit` into the branch checked out in `worktree` and leave it unfinished: the files
    in conflict. Raises GitError, with nothing left there, also when none is."""
    args = ("merge", "--no-commit", "--no-ff", "-m", message, commit)
    try:
        _, out, err = _run(worktree, args, MERGE_TIMEOUT, own_env())
    except GitError:  # it took too long, perhaps half-way
        if merging(worktree):
            abort_merge(worktree)
        raise
    began = merging(worktree) is not None
    if began and (files := unmerged(worktree)):
        return files
    if began:
        abort_merge(worktree)
        raise GitError("nothing conflicts any more")
    raise GitError(f"git merge {commit}: {err.strip() or out.strip()}")


def abort_merge(worktree: str | Path) -> None:
    git(worktree, "merge", "--abort", timeout=CHECK_TIMEOUT, env=own_env())


def merged_tree(
    repo: str | Path, base: str, head: str, since: str | None = None
) -> tuple[str, list[str]]:
    """The files of the merge of the commit `head` into the commit `base`, as a tree, without a
    checkout; and those both changed in ways git cannot join ([]: none). `since`: the commit to
    count both sides' changes from, in place of where they parted (git 2.40). Raises GitError."""
    from_ = (f"--merge-base={since}",) if since else ()
    args = ("merge-tree", "--write-tree", *from_, "-z", "--name-only", "--no-messages", base, head)
    found = feed(repo, own_env(), *args, timeout=MERGE_TIMEOUT).decode("utf-8", "replace")
    tree, *files = found.split("\0")
    return tree, [name for name in files if name]


def commit_merge(repo: str | Path, tree: str, base: str, head: str, message: str) -> str:
    """The commit of a merge with the files `tree` (merged_tree), as `git merge --no-ff` makes it:
    nothing points to it yet. It is signed where the owner signs commits; the repository's merge
    and commit hooks don't run. Raises GitError."""
    env = own_env()
    args = ("commit-tree", *_sign(repo, env), tree, "-p", base, "-p", head, "-m", message)
    return git(repo, *args, timeout=MERGE_TIMEOUT, env=env)


def _sign(repo: str | Path, env: dict[str, str]) -> tuple[str, ...]:
    signs = _run(repo, ("config", "--type=bool", "commit.gpgsign"), CHECK_TIMEOUT, env)[1].strip()
    return ("-S",) if signs == "true" else ()


@dataclass(frozen=True)
class Replay:
    """Commits made again on another one. `tip`: the last one made; `stopped`: the commit that
    conflicts there, in `files`, after which none was made; `dropped`: those that would change
    nothing there."""

    tip: str
    stopped: str | None = None
    files: tuple[str, ...] = ()
    dropped: tuple[str, ...] = ()


def replay(repo: str | Path, onto: str, commits: list[str], sign: bool = False) -> Replay:
    """Make `commits`, none of them a merge, again on the commit `onto`, in this order, as a
    cherry-pick or a rebase would, without a checkout: nothing points to them yet. Each keeps its
    author, date and message. One that changes nothing there is dropped, unless it was made empty.
    `sign`: where the owner signs commits. The repository's hooks don't run. Raises GitError."""
    env = own_env()
    signs = _sign(repo, env) if sign else ()
    tip, dropped = onto, []
    for commit in commits:
        parent = _ref(repo, f"{commit}^", env) or _nothing(repo, env)
        tree, files = merged_tree(repo, tip, commit, parent)
        if files:
            return Replay(tip, commit, tuple(files), tuple(dropped))
        before, own, since = git(
            repo, "rev-parse", f"{tip}^{{tree}}", f"{commit}^{{tree}}", f"{parent}^{{tree}}",
            timeout=CHECK_TIMEOUT, env=env,
        ).splitlines()  # fmt: skip
        if tree == before and own != since:
            dropped.append(commit)
            continue
        said = git(
            repo, "show", "--no-patch", "--no-show-signature", "--format=%an%x00%ae%x00%ad",
            "--date=raw", commit, timeout=CHECK_TIMEOUT, env=env,
        ).split("\0")  # fmt: skip
        names = ("GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_AUTHOR_DATE")
        by = env | dict(zip(names, (*said[:2], f"@{said[2]}"), strict=True))
        message = feed(repo, env, "log", "-1", "--no-show-signature", "--format=%B", commit)
        # git log ends what it prints with a line end of its own.
        args = ("commit-tree", *signs, tree, "-p", tip, "-F", "-")
        tip = feed(repo, by, *args, data=message.removesuffix(b"\n")).decode().strip()
    return Replay(tip, dropped=tuple(dropped))


def _nothing(repo: str | Path, env: dict[str, str]) -> str:
    """A commit without files: what a first commit is counted from."""
    tree = feed(repo, env, "hash-object", "-w", "-t", "tree", "--stdin").decode().strip()
    who = {"GIT_AUTHOR_NAME": "x", "GIT_AUTHOR_EMAIL": "x", "GIT_COMMITTER_NAME": "x"}
    by = env | who | {"GIT_COMMITTER_EMAIL": "x"}
    return git(repo, "commit-tree", tree, "-m", "nothing", timeout=CHECK_TIMEOUT, env=by)


def to_replay(repo: str | Path, onto: str, head: str) -> list[str]:
    """The commits of `head` that a rebase onto the commit `onto` makes again, the oldest first:
    no merges, and none whose change `onto` has already. Raises GitError."""
    args = ("rev-list", "--reverse", "--topo-order", "--no-merges", "--right-only", "--cherry-pick")
    return git(
        repo, *args, f"{onto}...{head}", "--", timeout=MERGE_TIMEOUT, env=own_env()
    ).splitlines()


def begin(worktree: str | Path, what: str, *args: str) -> list[str]:
    """Run `git merge`, `git rebase` or `git cherry-pick` (`what`) in the worktree and leave it
    where it stops at a conflict: the files in conflict. Raises GitError, with everything put back,
    when it stops for anything else; [] when it didn't stop."""
    env = own_env() | {"GIT_EDITOR": "true"}
    try:
        code, out, err = _run(worktree, (what, *args), MERGE_TIMEOUT, env)
    except GitError:  # it took too long, perhaps half-way
        abort(worktree)
        raise
    if code == 0:
        return []
    if files := unmerged(worktree):
        return files
    abort(worktree)
    raise GitError(f"git {what}: {err.strip() or out.strip()}")


def abort(worktree: str | Path) -> None:
    """Put back what an unfinished merge, rebase, cherry-pick or revert found there, if any."""
    if found := unfinished(worktree):
        git(worktree, found[0], "--abort", timeout=CHECK_TIMEOUT, env=own_env())


def rebasing(repo: str | Path) -> dict[str, Path]:
    """The branches that an unfinished rebase is of, each with its worktree. Git lists that one as
    having none checked out, but the branch is not free to move. Raises GitError."""
    listing = git(repo, "worktree", "list", "--porcelain", timeout=CHECK_TIMEOUT)
    found: dict[str, Path] = {}
    for block in listing.split("\n\n"):
        lines = block.splitlines()
        if "detached" not in lines or not lines[0].startswith("worktree "):
            continue
        path = Path(lines[0].removeprefix("worktree "))
        if not path.is_dir():
            continue
        for name in ("rebase-merge", "rebase-apply"):
            args = ("rev-parse", "--path-format=absolute", "--git-path", f"{name}/head-name")
            with contextlib.suppress(OSError):
                ref = Path(git(path, *args, timeout=CHECK_TIMEOUT)).read_text().strip()
                found[ref.removeprefix("refs/heads/")] = path
    return found


def changed_files(worktree: str | Path) -> list[str]:
    """The files git tracks there that have changes not committed. Raises GitError."""
    args = ("status", "--porcelain=v1", "-z", "--untracked-files=no", "--no-renames")
    found = feed(worktree, own_env(), *args, timeout=CHECK_TIMEOUT).decode("utf-8", "replace")
    return [entry[3:] for entry in found.split("\0") if len(entry) > 3]


def replace_branch(repo: str | Path, branch: str, old: str, new: str) -> bool:
    """Have `branch` be at `new`, which need not have the commit `old` it is at: in the worktree
    that has it checked out, whose files follow, else its ref alone. False when it is no longer at
    `old`. Raises GitError when a file there is in the way, with nothing changed."""
    where = checked_out(repo, branch)
    if where is None:
        args = ("update-ref", "-m", "rebase", f"refs/heads/{branch}", new, old)
        return _run(repo, args, CHECK_TIMEOUT)[0] == 0
    if git(where, "rev-parse", "HEAD", timeout=CHECK_TIMEOUT) != old:
        return False
    git(where, "reset", "--quiet", "--keep", new, timeout=MERGE_TIMEOUT)
    return True


def remote_tip(repo: str | Path, remote: str, branch: str, seconds: float) -> str | None:
    """The commit the remote's `branch` is at now, fetched; None when it has no such branch.
    Raises GitError when the remote can't be asked."""
    ref = f"refs/heads/{branch}"
    found = git(repo, "ls-remote", remote, ref, timeout=seconds, env=own_env()).split()
    if not found:
        return None
    quiet = ("--quiet", "--no-write-fetch-head")  # the owner's own FETCH_HEAD stays
    git(repo, "fetch", *quiet, remote, ref, timeout=seconds, env=own_env())
    return found[0]


def has_commit(repo: str | Path, remote: str, commit: str, seconds: float) -> bool:
    """Whether the repository has the commit (an id), fetched from the remote if it has to be:
    False when the remote doesn't give it in time."""
    env = own_env()
    if not is_commit(commit):
        return False
    if resolve_commit(repo, commit, env):
        return True
    args = ("fetch", "--quiet", "--no-write-fetch-head", remote, commit)
    try:
        return _run(repo, args, seconds, env)[0] == 0
    except GitError:
        return False


def ready(worktree: str | Path, branch: str, env: dict[str, str]) -> None:
    """Raises GitError unless the worktree has `branch` checked out and nothing unfinished."""
    found = head_branch(worktree)
    if found != branch:
        raise GitError(f"{worktree} has {f'`{found}`' if found else 'no branch'} checked out")
    if left := unfinished(worktree):
        raise GitError(f"a {left[0]} is not finished there")


def new_secrets(root: str | Path, secrets: tuple[str, ...], env: dict[str, str]) -> list[str]:
    """The files that git does not know yet, not ignored, that one of the ignore patterns
    `secrets` matches, from the repository's top (`root`)."""
    if not secrets:
        return []
    new = ("ls-files", "--others", "-z")
    shown = git(root, *new, "--exclude-standard", timeout=CHECK_TIMEOUT, env=env)
    match = [f"--exclude={pattern}" for pattern in secrets]
    named = git(root, *new, "--ignored", *match, timeout=CHECK_TIMEOUT, env=env)
    return sorted(set(filter(None, shown.split("\0"))) & set(named.split("\0")))


def commit_all(
    worktree: str | Path,
    branch: str,
    message: str,
    leave: tuple[str, ...] = (),
    secrets: tuple[str, ...] = (),
) -> tuple[str, int, list[str]] | None:
    """Commit every change in the worktree on `branch`, untracked files included, but nothing below
    the folders `leave` and no new file that one of the ignore patterns `secrets` matches: the
    commit, how many files it has and the secret ones left out; None: nothing to commit. The project's own hooks run. Raises GitError, also when another branch or none is
    checked out there, or a merge is not finished: its conflicts would be committed."""
    env = own_env()
    ready(worktree, branch, env)
    # Mostly nothing is left: seen without the index's lock, which others may want.
    if not _changes(worktree, CHECK_TIMEOUT, env):
        return None
    # What an agent staged is unstaged first: it may be among what is left out.
    git(worktree, "reset", "--quiet", timeout=CHECK_TIMEOUT, env=env)
    root = git(worktree, "rev-parse", "--show-toplevel", timeout=CHECK_TIMEOUT, env=env)
    left = new_secrets(root, secrets, env)
    kept = [f":(exclude,top){folder}" for folder in leave]
    kept += [f":(exclude,top,literal){path}" for path in left]
    git(worktree, "add", "--all", "--", ":/", *kept, timeout=MERGE_TIMEOUT, env=env)
    staged = ("diff", "--cached", "--name-only", "--no-renames", "-z")
    files = git(worktree, *staged, timeout=CHECK_TIMEOUT, env=env).split("\0")
    if not any(files):
        return None
    git(worktree, "commit", "--quiet", "-m", message, timeout=MERGE_TIMEOUT, env=env)
    head = git(worktree, "rev-parse", "HEAD", timeout=CHECK_TIMEOUT, env=env)
    return head, len([name for name in files if name]), left


@contextlib.contextmanager
def head_index(worktree: str | Path, env: dict[str, str]) -> Iterator[str]:
    """An index of its own, for GIT_INDEX_FILE, thrown away after: it has HEAD's files, whatever
    is staged in the worktree's, which is left as it is. Made from that one, so git knows which
    files are unchanged without reading them. Raises GitError."""
    with tempfile.TemporaryDirectory(prefix="agentd-index-") as folder:
        index = str(Path(folder, "index"))
        with contextlib.suppress(FileNotFoundError):
            shutil.copy2(_index(worktree, env), index)  # its time too: git compares with it
        own = env | {"GIT_INDEX_FILE": index}
        git(worktree, "read-tree", "--reset", "HEAD", timeout=CHECK_TIMEOUT, env=own)
        yield index


def work_tree_id(
    worktree: str | Path, leave: tuple[str, ...] = (), secrets: tuple[str, ...] = ()
) -> str:
    """The id of the tree that `commit_all` would commit, with the same left out, whatever is
    committed already: the same for the same files. Nothing of the worktree changes. Raises
    GitError."""
    env = own_env()
    root = git(worktree, "rev-parse", "--show-toplevel", timeout=CHECK_TIMEOUT, env=env)
    kept = [f":(exclude,top){folder}" for folder in leave]
    with head_index(worktree, env) as index:
        own = env | {"GIT_INDEX_FILE": index}
        kept += [f":(exclude,top,literal){path}" for path in new_secrets(root, secrets, own)]
        git(worktree, "add", "--all", "--", ":/", *kept, timeout=MERGE_TIMEOUT, env=own)
        return git(worktree, "write-tree", timeout=CHECK_TIMEOUT, env=own)


def _index(worktree: str | Path, env: dict[str, str]) -> Path:
    args = ("rev-parse", "--path-format=absolute", "--git-path", "index")
    return Path(git(worktree, *args, timeout=CHECK_TIMEOUT, env=env))


HOOK_SAID = 2000  # characters kept of what a refused commit printed, its end


def commit_chosen(
    worktree: str | Path, branch: str, message: str, choose: Callable[[str], None]
) -> tuple[str, int] | None:
    """Commit on `branch` what `choose` puts in the index it is given, one that has HEAD's files:
    the commit and how many files it has; None: nothing differs. The project's own hooks run.
    What was not chosen stays in the worktree, and what was staged of other files stays staged.
    The worktree's index is locked meanwhile, as git does, so no other commit gets in between.
    Raises GitError, also as `commit_all` does for a branch or a merge."""
    env = own_env()
    index = _index(worktree, env)
    lock = Path(f"{index}.lock")
    try:
        os.close(os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o666))
    except FileExistsError:
        raise GitError(
            "another git command is running in this worktree: try again. If none is, one was cut"
            f" short and left {lock}, which can be deleted"
        ) from None
    held = True
    try:
        ready(worktree, branch, env)
        with head_index(worktree, env) as scratch:
            own = env | {"GIT_INDEX_FILE": scratch}
            before = git(worktree, "rev-parse", "HEAD", timeout=CHECK_TIMEOUT, env=env)
            choose(scratch)
            same = ("diff", "--cached", "--quiet", "--no-ext-diff", "--ignore-submodules=none")
            code, _, err = _run(worktree, same, CHECK_TIMEOUT, own)
            if code == 0:
                return None
            if code != 1:
                raise GitError(f"git diff: {err.strip()}")
            args = ("commit", "--quiet", "-m", message)
            code, out, err = _run(worktree, args, MERGE_TIMEOUT, own, lenient=True)
            if code != 0:
                said = "\n".join(filter(None, (out.strip(), err.strip())))
                raise GitError(f"git did not commit: {said[-HOOK_SAID:] or 'it gave no reason'}")
            head = git(worktree, "rev-parse", "HEAD", timeout=CHECK_TIMEOUT, env=env)
            # As the commit has them: a hook may have changed or added some.
            names = ("diff-tree", "-r", "-z", "--no-renames", "--name-only", before, head)
            files = feed(worktree, env, *names)
            try:
                with contextlib.suppress(FileNotFoundError):
                    shutil.copy2(index, scratch)
                listed = ("--pathspec-from-file=-", "--pathspec-file-nul")
                feed(worktree, own, "reset", "--quiet", *listed, data=files)
                shutil.copy2(scratch, lock)
                os.replace(lock, index)
                held = False  # from here on such a lock is someone else's
            except (GitError, OSError) as exc:
                raise GitError(
                    f"committed as {head[:12]}, but the worktree's index was not updated"
                    f" (run `git reset` there): {exc}"
                ) from None
            return head, files.count(b"\0")
    finally:
        if held:
            lock.unlink(missing_ok=True)


def is_ancestor(repo: str | Path, commit: str, tip: str) -> bool:
    """Whether `tip` has `commit` in its history. Raises GitError."""
    code, _, err = _run(repo, ("merge-base", "--is-ancestor", commit, tip), CHECK_TIMEOUT)
    if code not in (0, 1):
        raise GitError(f"git merge-base --is-ancestor {commit} {tip}: {err.strip()}")
    return code == 0


def push_commit(
    worktree: str | Path, remote: str, commit: str, branch: str, seconds: float
) -> bool:
    """Push `commit` to the remote's `branch` as a fast-forward: False when the branch moved
    on there meanwhile (git refuses it). Raises GitError for any other refusal."""
    args = ("push", "--quiet", remote, f"{commit}:refs/heads/{branch}")
    env = own_env() | {"LC_ALL": "C"}  # its reason is read
    code, out, err = _run(worktree, args, seconds, env)
    if code == 0:
        return True
    if any(word in err for word in ("non-fast-forward", "fetch first", "[rejected]")):
        return False
    raise GitError(f"git push {remote} {branch}: {err.strip() or out.strip()}")


def checked_out(repo: str | Path, branch: str) -> Path | None:
    """The worktree of the repository that has `branch` checked out; None: none has."""
    listing = git(repo, "worktree", "list", "--porcelain", timeout=CHECK_TIMEOUT)
    path = None
    for line in listing.splitlines():
        if line.startswith("worktree "):
            path = Path(line.removeprefix("worktree "))
        elif line == f"branch refs/heads/{branch}":
            # One gone from the disk is listed until git prunes it.
            return path if path and path.is_dir() else None
    return None


def move_branch(repo: str | Path, branch: str, old: str, new: str) -> bool:
    """Move `branch` from the commit `old` on to `new`, a commit that has it: in the worktree
    that has it checked out as a fast-forward (which leaves its other changes be), else its ref
    alone. False when the branch is no longer at `old`. Raises GitError when the checkout
    refuses, such as for a change of its own in a file the commits touch."""
    where = checked_out(repo, branch)
    if where is None:
        args = ("update-ref", f"refs/heads/{branch}", new, old)
        return _run(repo, args, CHECK_TIMEOUT)[0] == 0
    if git(where, "rev-parse", "HEAD", timeout=CHECK_TIMEOUT) != old:
        return False
    git(where, "merge", "--ff-only", "--quiet", new, timeout=MERGE_TIMEOUT)
    return True


CHECK_TIMEOUT = 20.0  # seconds for one git command of `unsaved_work` and `branch_state`


def _left(deadline: float | None) -> float:
    """The timeout of the next git call: CHECK_TIMEOUT, and with `deadline`
    (time.monotonic()) at most the time left until then."""
    return CHECK_TIMEOUT if deadline is None else min(CHECK_TIMEOUT, deadline - time.monotonic())


def _changes(path: str | Path, timeout: float, env: dict[str, str] | None = None) -> int:
    """The number of uncommitted changes (untracked files count) in the worktree `path`."""
    # No optional locks: never take the index lock of a worktree another agent uses.
    status = git(path, "--no-optional-locks", "status", "--porcelain", timeout=timeout, env=env)
    return len(status.splitlines())


def uncommitted(path: str | Path) -> int:
    """The number of uncommitted changes in the worktree `path`, untracked files included."""
    return _changes(path, CHECK_TIMEOUT, own_env())


def _unmerged(
    repo: str | Path,
    tips: list[str],
    base: str,
    timeout: float,
    env: dict[str, str] | None = None,
    also: tuple[str, ...] = (),
) -> int:
    """The number of commits reachable from any of `tips` that are not in `base`; 0: nothing
    there is missing from the base, or from those of `also` (for `unsaved_work` and `branch_state` alike)."""
    args = ("rev-list", "--count", *tips, "--not", base, *also, "--")
    return int(git(repo, *args, timeout=timeout, env=env))


def unsaved_work(
    repo: str | Path,
    path: str | Path,
    branch: str,
    base: str,
    deadline: float | None = None,
    also: tuple[str, ...] = (),
) -> tuple[int, int]:
    """What would be lost without the branch and the worktree at `path`: the number of
    commits not in `base`, nor in those of `also`, that are reachable from `branch` or from the worktree's HEAD
    (detached, or on another branch), and of uncommitted changes (untracked files count)
    in the worktree. A branch or worktree that no longer exists has none. Every git call
    ends within CHECK_TIMEOUT and, with `deadline` (time.monotonic()), by then. Raises
    GitError, also when `path` exists but is not that worktree."""
    tips = [f"refs/heads/{branch}"] if branch_exists(repo, branch, timeout=_left(deadline)) else []
    changes = 0
    where = repo
    if Path(path).exists():
        top = git(path, "rev-parse", "--show-toplevel", timeout=_left(deadline))
        if Path(top).resolve() != Path(path).resolve():
            raise GitError(f"{path} is not a git worktree")
        changes = _changes(path, _left(deadline))
        tips.append("HEAD")
        where = path
    commits = 0
    if tips:
        commits = _unmerged(where, tips, base, _left(deadline), also=also)
    return commits, changes


def disposable(repo: str | Path, path: str | Path, branch: str, base: str) -> bool:
    """Whether the worktree of `repo` at `path` can go while `branch` stays: it has `branch`
    checked out, no uncommitted change (untracked files count, ignored ones do not), and no
    commit that is neither in `base` nor on a branch of a remote, as last fetched or pushed.
    Raises GitError, also when `path` is no such worktree."""
    verified_worktree(repo, path)
    env = own_env()
    code, head, _ = _run(path, ("symbolic-ref", "--quiet", "HEAD"), CHECK_TIMEOUT, env)
    if code != 0 or head.strip() != f"refs/heads/{branch}":
        return False
    status = ("-c", "status.showUntrackedFiles=normal", "--no-optional-locks", "status")
    if git(path, *status, "--porcelain", timeout=CHECK_TIMEOUT, env=env):
        return False
    only_here = ("rev-list", "--max-count=1", "HEAD", "--not", base, "--remotes", "--")
    return not git(path, *only_here, timeout=CHECK_TIMEOUT, env=env)


def remove_clean_worktree(repo: str | Path, path: str | Path) -> None:
    """Remove the worktree at `path`, keeping its branch. git refuses (GitError) when it has
    uncommitted changes, is locked or has submodules."""
    args = ("-c", "status.showUntrackedFiles=normal", "worktree", "remove", str(path))
    git(repo, *args, timeout=MERGE_TIMEOUT, env=own_env())


def last_commit(
    repo: str | Path, path: str | Path, branch: str, deadline: float | None = None
) -> datetime | None:
    """When the latest commit of `branch` or of the HEAD of its worktree at `path` was made;
    None when neither exists. Ends in time as `unsaved_work` does. Raises GitError."""
    tips = [f"refs/heads/{branch}"] if branch_exists(repo, branch, timeout=_left(deadline)) else []
    where = repo
    if Path(path).exists():
        tips.append("HEAD")
        where = path
    if not tips:
        return None
    times = git(where, "show", "-s", "--format=%ct", *tips, "--", timeout=_left(deadline))
    return datetime.fromtimestamp(max(int(line) for line in times.split()), UTC)


def feed(
    where: str | Path, env: dict[str, str], *args: str, data: bytes = b"", timeout: float = 600.0
) -> bytes:
    """git with `data` on its input, for the plumbing of copies.py: its output as it is. Names
    are taken literally. Raises GitError, also when git cannot be run."""
    # check-ignore refuses the option: its caller starts each name with "./" instead.
    literal = () if args[0] == "check-ignore" else ("--literal-pathspecs",)
    command = ["git", "-C", str(where), *literal, *args]
    try:
        done = subprocess.run(command, input=data, capture_output=True, env=env, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise GitError(f"git {args[0]}: no answer within {timeout:g} s") from None
    except OSError as exc:
        raise GitError(f"git could not be run: {exc}") from None
    # check-ignore: 1 when it ignores none of them; merge-tree: 1 when files conflict
    if done.returncode and not (args[0] in ("check-ignore", "merge-tree") and done.returncode == 1):
        said = done.stderr.decode("utf-8", "replace").strip()
        raise GitError(f"git {args[0]}: {said or 'failed'}")
    return done.stdout


# A branch name as `branch_state` accepts it: no leading "-", no "..", no "@{", no whitespace
# or control characters and none of ~^:?*[\ (so it can only ever name refs/heads/<name>).
_BAD_BRANCH = re.compile(r"^-|\.\.|@\{|[\s\x00-\x1f\x7f~^:?*\[\\]")
_COMMIT = re.compile(r"[0-9a-f]{40}([0-9a-f]{24})?")
_ABBREVIATED = re.compile(r"[0-9a-f]{7,64}")


def valid_branch(name: object) -> bool:
    return isinstance(name, str) and bool(name) and not _BAD_BRANCH.search(name)


def is_commit(text: str) -> bool:
    """A full commit id (SHA-1 or SHA-256), lower case: never a ref or an option."""
    return bool(_COMMIT.fullmatch(text))


# The variables that point git at another repository, worktree, index or object store (git
# rev-parse --local-env-vars): they would override -C, so `branch_state` runs git without them.
REPOSITORY_ENV = (
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_CONFIG",
    "GIT_CONFIG_PARAMETERS",
    "GIT_CONFIG_COUNT",
    "GIT_OBJECT_DIRECTORY",
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_IMPLICIT_WORK_TREE",
    "GIT_GRAFT_FILE",
    "GIT_INDEX_FILE",
    "GIT_NO_REPLACE_OBJECTS",
    "GIT_REPLACE_REF_BASE",
    "GIT_PREFIX",
    "GIT_SHALLOW_FILE",
    "GIT_COMMON_DIR",
    "GIT_INTERNAL_SUPER_PREFIX",  # named up to git 2.39
)


def private_env(git_dir: str | Path, work_tree: str | Path) -> dict[str, str]:
    """The environment that has git keep `work_tree` in the repository at `git_dir`, elsewhere."""
    return own_env() | {"GIT_DIR": str(git_dir), "GIT_WORK_TREE": str(work_tree)}


def own_env() -> dict[str, str]:
    """This process's environment without REPOSITORY_ENV (and GIT_CONFIG_KEY_n/VALUE_n)."""
    return {
        name: value
        for name, value in os.environ.items()
        if name not in REPOSITORY_ENV
        and not name.startswith(("GIT_CONFIG_KEY_", "GIT_CONFIG_VALUE_"))
    }


@dataclass(frozen=True)
class BranchState:
    """What `branch_state` found. `tip`: the branch's commit, None when it does not exist
    (or on error); `ahead`/`behind`: commits on the branch not in the base and the other
    way round (when the worktree's HEAD is not the branch's tip, `ahead` counts the
    commits not in the base on the branch or at that HEAD, and `behind` is None);
    `dirty`: uncommitted changes in the worktree, None when no worktree was checked;
    `merged`: see `branch_state`; `reached`: whether the work at `ahead_tip` is in the
    base (True), is not or git no longer has that commit (False: forget it), or was not
    asked (None); `error`: why nothing could be told (then every other field is None)."""

    tip: str | None = None
    ahead: int | None = None
    behind: int | None = None
    dirty: int | None = None
    merged: bool = False
    reached: bool | None = None
    error: str | None = None


def _reached(
    repo: str | Path, commit: str, base_ref: str, deadline: float | None, env: dict[str, str]
) -> bool:
    """Whether every commit of `commit` that is not in the base has a patch-equivalent one
    there (`git cherry`: no "+" line); an ancestor of the base has none to look for. False
    as well when git no longer has `commit` (asked only after cherry failed). Raises
    GitError when that cannot be told (a timeout, another failure)."""
    code, out, err = _run(repo, ("cherry", base_ref, commit), _left(deadline), env)
    if code == 0:
        return not any(line.startswith("+") for line in out.splitlines())
    known = ("rev-parse", "--verify", "--quiet", f"{commit}^{{commit}}")
    if _run(repo, known, _left(deadline), env)[0] == 1:
        return False
    raise GitError(f"git cherry {base_ref} {commit}: {err.strip() or out.strip()}")


def branch_state(
    repo: str | Path,
    branch: str,
    base: str,
    worktree: str | Path | None = None,
    ahead_tip: str | None = None,
    deadline: float | None = None,
    in_base: bool = False,
) -> BranchState:
    """The state of `branch` of the repository at `repo` (a registered project's path)
    against its local branch `base`, with the uncommitted changes of `worktree` (an
    agent's worktree on that branch; checked only when it exists and is verified to be
    a worktree of `repo`: its top level is `worktree` and its common git directory the
    repository's).

    `merged`: nothing on the branch (if it still exists) or at the worktree's HEAD is
    missing from the base (the test of `unsaved_work`), the worktree, if checked, is
    clean, and the work at `ahead_tip` (the branch's tip when it was last seen ahead of
    the base) is in the base: `in_base` (known from an earlier check) or, asked only then,
    every commit of it is in the base or has a patch-equivalent one there (git cherry: so
    a rebased or reworded branch merged counts, one reset to the base does not). The
    answer is `reached`; a tip git no longer has is reported as not reached.

    At most 5 git calls (a 6th only when the cherry call fails, to tell a tip git no
    longer has from an error), each within CHECK_TIMEOUT and, with `deadline`
    (time.monotonic()), by then, run only in `repo` and in the verified `worktree`,
    without the environment variables that would point git elsewhere (REPOSITORY_ENV).
    Names that could be read as anything but a local branch are refused before any git
    call. Never raises: a failure is returned as `error`."""
    if not valid_branch(branch) or not valid_branch(base):
        return BranchState(error=f"not a usable branch name: {branch!r} (base {base!r})")
    if ahead_tip is not None and not _COMMIT.fullmatch(ahead_tip):
        return BranchState(error=f"not a commit id: {ahead_tip!r}")
    env = own_env()
    head, base_ref = f"refs/heads/{branch}", f"refs/heads/{base}"
    # 1: the common git directory, the base and the branch's tip. With --revs-only a missing
    # branch prints nothing (and a missing base nothing from there on).
    probe = ("rev-parse", "--path-format=absolute", "--git-common-dir", "--revs-only")
    verify = ("rev-parse", "--show-toplevel", "--path-format=absolute", "--git-common-dir")
    try:
        found = git(repo, *probe, base_ref, head, timeout=_left(deadline), env=env).splitlines()
        if len(found) < 2:
            raise GitError(f"there is no branch {base} in {repo}")
        common, tip = Path(found[0]).resolve(), found[2] if len(found) > 2 else None
        dirty = at = None
        if worktree is not None and Path(worktree).exists():
            # 2: is it a worktree of this repository, and where is its HEAD; 3: its changes.
            args = (*verify, "--verify", "HEAD")
            found = git(worktree, *args, timeout=_left(deadline), env=env).splitlines()
            where = [Path(line).resolve() for line in found[:2]]
            if len(found) != 3 or where != [Path(worktree).resolve(), common]:
                raise GitError(f"{worktree} is not a worktree of {repo}")
            dirty, at = _changes(worktree, _left(deadline), env), found[2]
        # 4: the commits not in the base (and, for the branch alone, those it lacks).
        behind = None
        if tip is not None and at in (None, tip):
            both = ("rev-list", "--left-right", "--count", f"{head}...{base_ref}", "--")
            counted = git(repo, *both, timeout=_left(deadline), env=env).split()
            unmerged = int(counted[0])
            behind = int(counted[1])
        else:
            tips = [t for t in (tip and head, at) if t]
            unmerged = _unmerged(repo, tips, base_ref, _left(deadline), env) if tips else 0
        # 5 (6): did the work at `ahead_tip` reach the base; asked once per tip, and only
        # when the rest says merged.
        reached = True if ahead_tip and in_base else None
        if ahead_tip and not in_base and unmerged == 0 and not dirty:
            reached = _reached(repo, ahead_tip, base_ref, deadline, env)
    except (GitError, OSError, ValueError, IndexError) as exc:
        return BranchState(error=str(exc) or type(exc).__name__)
    ahead = unmerged if tip is not None else None
    merged = bool(reached) and unmerged == 0 and not dirty
    return BranchState(tip, ahead, behind, dirty, merged, reached)


def _cap(text: str, limit: int | None) -> str:
    """At most `limit` lines (None or 0: all), then `(+N more)` for the rest."""
    lines = text.splitlines()
    if not limit or len(lines) <= limit:
        return text
    return "\n".join([*lines[:limit], f"(+{len(lines) - limit} more)"])


def summary(
    path: str | Path,
    base_ref: str,
    max_commits: int | None = None,
    max_status: int | None = None,
) -> str:
    """Commits and uncommitted changes of a worktree relative to its base.

    `max_commits`/`max_status` cap the commit and status lines (None or 0: all).
    """
    try:
        commits = _cap(git(path, "log", "--oneline", f"{base_ref}..HEAD"), max_commits)
        dirty = _cap(git(path, "status", "--short"), max_status)
    except GitError as exc:
        return str(exc)
    parts = []
    if commits:
        parts.append(f"commits since {base_ref}:\n{commits}")
    if dirty:
        parts.append(f"uncommitted:\n{dirty}")
    return "\n".join(parts) or "no changes"


# -- reading a worktree for the dashboard's code view -----------------------------------
#
# An agent can write its repository's configuration and attributes, so these calls must not
# run anything that configuration names: no external diff or textconv driver, no fsmonitor
# hook, no clean filter (every configured filter driver is blanked, see `view_env`), no lazy
# fetch of a partial clone, and no git started inside a submodule (whose own configuration
# would apply): diffs show a submodule as its commit only and never ask whether its work
# tree is dirty, whatever `diff.submodule`, `diff.ignoreSubmodules` or `submodule.*.ignore`
# say. No pager, no optional locks (nothing written to the index), paths taken literally.
# Names are listed the same way whatever the repository's own settings: composed (NFC) on
# macOS, where git converts what the file system gives it (core.precomposeUnicode), so that a
# name stored decomposed on disk is never listed in the bytes it has there; and ignore
# patterns match in any letter case (core.ignoreCase), the stricter reading.
# Every call is read as a stream and stops at a byte cap (`_run_capped`) and a timeout, and
# runs without REPOSITORY_ENV.

VIEW_FLAGS = (
    "--no-pager",
    "--no-optional-locks",
    "--literal-pathspecs",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.quotePath=false",
    "-c",
    "core.precomposeUnicode=true",
    "-c",
    "core.ignoreCase=true",
    "-c",
    "diff.submodule=short",
    "-c",
    "submodule.recurse=false",
)
DIFF_FLAGS = (
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--no-color",
    "--no-relative",
    "--submodule=short",
    "--ignore-submodules=dirty",
)
VIEW_CAP = 4 * 1024 * 1024  # bytes of one git call's output, unless the caller sets another
READ_CHUNK = 64 * 1024
ERROR_CAP = 64 * 1024  # bytes of git's error output kept
SUBMODULE = "160000"  # the mode of a submodule's entry (a commit, not a file)


@dataclass(frozen=True)
class Output:
    """What a capped git call printed: `text` (UTF-8, invalid bytes replaced) of the `read`
    bytes taken, at most the cap; `cut`: the cap was reached and git was stopped."""

    text: str
    cut: bool
    read: int


def _stop(proc: subprocess.Popen) -> None:
    """Kill git's process group (helpers too) and give it KILL_GRACE to go."""
    with contextlib.suppress(ProcessLookupError, PermissionError):
        os.killpg(proc.pid, signal.SIGKILL)
    with contextlib.suppress(subprocess.TimeoutExpired):
        proc.wait(timeout=KILL_GRACE)


def _run_capped(
    repo: str | Path, args: tuple[str, ...], timeout: float, env: dict[str, str], cap: int
) -> tuple[int | None, bytes, str, bool]:
    """Run git, reading its output as it comes and never more than `cap` bytes of it:
    (exit code, None when stopped; stdout; stderr; cut). Reaching the cap counts as cut:
    git is stopped (its process group killed). Raises GitError when git does not end
    within `timeout` (it is stopped then too)."""
    proc = subprocess.Popen(
        ["git", "-C", str(repo), *args],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        start_new_session=True,
        env=env,
    )
    assert proc.stdout is not None and proc.stderr is not None
    out, err, cut = bytearray(), bytearray(), False
    deadline = time.monotonic() + timeout
    try:
        with selectors.DefaultSelector() as pipes:
            pipes.register(proc.stdout, selectors.EVENT_READ)
            pipes.register(proc.stderr, selectors.EVENT_READ)
            while pipes.get_map() and not cut:
                left = deadline - time.monotonic()
                if left <= 0:
                    _stop(proc)
                    raise GitError(f"git {args[-1]}: no answer within {timeout:g} s")
                for key, _ in pipes.select(left):
                    if key.fileobj is proc.stdout:
                        chunk = os.read(key.fd, min(READ_CHUNK, cap - len(out)))
                        out += chunk
                        cut = len(out) >= cap
                    else:
                        chunk = os.read(key.fd, READ_CHUNK)
                        err += chunk[: max(0, ERROR_CAP - len(err))]
                    if not chunk:
                        pipes.unregister(key.fileobj)
                    if cut:
                        break
        if cut:
            _stop(proc)
            return None, bytes(out), err.decode("utf-8", "replace"), True
        try:
            code = proc.wait(timeout=max(0.0, deadline - time.monotonic()) + KILL_GRACE)
        except subprocess.TimeoutExpired:
            _stop(proc)
            raise GitError(f"git {args[-1]}: no answer within {timeout:g} s") from None
        return code, bytes(out), err.decode("utf-8", "replace"), False
    finally:
        proc.stdout.close()
        proc.stderr.close()


def view(worktree: str | Path, env: dict[str, str], *args: str, cap: int = VIEW_CAP) -> Output:
    """git with VIEW_FLAGS in `worktree`, at most `cap` bytes of its output."""
    code, out, err, cut = _run_capped(worktree, (*VIEW_FLAGS, *args), CHECK_TIMEOUT, env, cap)
    if not cut and code != 0:
        raise GitError(f"git {args[0]}: {err.strip() or 'failed'}")
    return Output(out.decode("utf-8", "replace"), cut, len(out))


def view_env(worktree: str | Path) -> dict[str, str]:
    """The environment of the code view's git calls: this process's without REPOSITORY_ENV,
    no lazy fetch, no fsmonitor hook, and every filter driver the configuration names
    blanked (no clean or smudge command, no process, not required), so that reading a
    worktree file, or writing one (put_entry), runs nothing."""
    env = own_env()
    env["GIT_NO_LAZY_FETCH"] = "1"
    code, out, _ = _run(
        worktree,
        ("--no-pager", "config", "--null", "--name-only", "--get-regexp", r"^filter\."),
        CHECK_TIMEOUT,
        env,
        lenient=True,
    )
    if code not in (0, 1):  # 1: none configured
        raise GitError("git config: the filter drivers could not be read")
    drivers = {name[len("filter.") :].rpartition(".")[0] for name in out.split("\0") if name}
    blank = [("core.fsmonitor", "false")] + [
        (f"filter.{driver}.{key}", value)
        for driver in sorted(drivers)
        for key, value in (("clean", ""), ("smudge", ""), ("process", ""), ("required", "false"))
    ]
    env["GIT_CONFIG_COUNT"] = str(len(blank))
    for index, (key, value) in enumerate(blank):
        env[f"GIT_CONFIG_KEY_{index}"] = key
        env[f"GIT_CONFIG_VALUE_{index}"] = value
    return env


def verified_worktree(repo: str | Path, worktree: str | Path) -> Path:
    """The resolved top level of `worktree` once it is verified to be a worktree of the
    repository at `repo`: its top level is `worktree` itself and its common git directory
    the repository's. Raises GitError (also when it does not exist)."""
    if not Path(worktree).is_dir():
        raise GitError(f"{worktree} does not exist")
    env = own_env()
    args = ("rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir")
    found = git(worktree, *args, timeout=CHECK_TIMEOUT, env=env).splitlines()
    common = git(repo, *args[:2], args[3], timeout=CHECK_TIMEOUT, env=env)
    top = Path(worktree).resolve()
    if len(found) != 2 or [Path(p).resolve() for p in found] != [top, Path(common).resolve()]:
        raise GitError(f"{worktree} is not a worktree of {repo}")
    return top


def resolve_commit(worktree: str | Path, revision: str, env: dict[str, str]) -> str | None:
    """The commit `revision` names in the worktree's repository (a branch, a remote-tracking
    branch, a tag, a commit id, …), None when it names none. Never read as an option."""
    if not revision or revision.startswith("-") or any(c in revision for c in "\0\n\r"):
        return None
    args = ("rev-parse", "--verify", "--quiet", "--end-of-options", f"{revision}^{{commit}}")
    code, out, _ = _run(worktree, (*VIEW_FLAGS, *args), CHECK_TIMEOUT, env, lenient=True)
    found = out.strip()
    return found if code == 0 and _COMMIT.fullmatch(found) else None


def merge_base(worktree: str | Path, commit: str, env: dict[str, str]) -> str | None:
    """The commit the worktree's HEAD shares with `commit` (an id), None when none."""
    if not _COMMIT.fullmatch(commit):
        raise GitError(f"not a commit id: {commit!r}")
    args = ("merge-base", commit, "HEAD")
    code, out, err = _run(worktree, (*VIEW_FLAGS, *args), CHECK_TIMEOUT, env, lenient=True)
    if code == 1:
        return None
    if code != 0 or not _COMMIT.fullmatch(out.strip()):
        raise GitError(f"git merge-base: {err.strip() or out.strip()}")
    return out.strip()


def count_commits(worktree: str | Path, since: str, env: dict[str, str]) -> int:
    """How many commits HEAD has that `since` (a commit id) does not."""
    if not _COMMIT.fullmatch(since):
        raise GitError(f"not a commit id: {since!r}")
    args = ("rev-list", "--count", f"{since}..HEAD", "--")
    code, out, err = _run(worktree, (*VIEW_FLAGS, *args), CHECK_TIMEOUT, env, lenient=True)
    if code != 0 or not out.strip().isdigit():
        raise GitError(f"git rev-list: {err.strip() or out.strip()}")
    return int(out.strip())


def commits_since(
    repo: str | Path, since: str, tip: str, leaving: tuple[str, ...], env: dict[str, str]
) -> int:
    """How many commits `tip` has that `since` (both ids) does not, without merges and those that only
    touch files below the folders `leaving`."""
    if not _COMMIT.fullmatch(since) or not _COMMIT.fullmatch(tip):
        raise GitError(f"not commit ids: {since!r}, {tip!r}")
    paths = [".", *(f":(exclude){folder}" for folder in leaving)]
    args = ("rev-list", "--count", "--no-merges", f"{since}..{tip}", "--", *paths)
    return int(git(repo, *args, timeout=CHECK_TIMEOUT, env=env))


@dataclass(frozen=True)
class Commit:
    """One commit: its id, author's name, author date (ISO 8601), subject and the paths it
    changed against its first parent (a merge: none)."""

    sha: str
    author: str
    date: str
    subject: str
    paths: list[str]


def branch_commits(
    worktree: str | Path, since: str, env: dict[str, str], limit: int, cap: int = VIEW_CAP
) -> tuple[list[Commit], bool]:
    """The commits HEAD has that `since` (a commit id) does not, newest first, at most
    `limit`, with the paths each changed. With whether git's output was cut at `cap` bytes
    (the last commit read may then miss paths, and is left out)."""
    if not _COMMIT.fullmatch(since):
        raise GitError(f"not a commit id: {since!r}")
    return _log(worktree, env, f"--max-count={limit}", f"{since}..HEAD", cap=cap)


def landed_commits(
    repo: str | Path, ids: list[str], tips: list[str], env: dict[str, str], cap: int = VIEW_CAP
) -> list[Commit]:
    """Those of the commits `ids` (whole or abbreviated) that one of `tips` (branches or other
    revisions; the ones that are gone are left out) has in its history. Raises GitError."""
    known = [tip for name in tips if (tip := resolve_commit(repo, name, env))]
    # One by one: git refuses all of them for one that is ambiguous.
    whole = [
        sha
        for each in ids
        if known and _ABBREVIATED.fullmatch(each) and (sha := resolve_commit(repo, each, env))
    ]
    if not whole:
        return []
    found, _ = _log(repo, env, "--no-walk", *dict.fromkeys(whole), cap=cap)
    args = ("rev-list", *(commit.sha for commit in found), "--not", *known, "--")
    output = view(repo, env, *args, cap=cap)
    if output.cut:
        raise GitError("git rev-list: too many commits")
    elsewhere = set(output.text.split())
    return [commit for commit in found if commit.sha not in elsewhere]


def _log(
    worktree: str | Path, env: dict[str, str], *revisions: str, cap: int
) -> tuple[list[Commit], bool]:
    """The commits `git log` lists for `revisions`, and whether its output was cut at `cap`."""
    # Each commit is a header entry starting with RS, then its paths, the first after a newline.
    log = ("log", "-z", "--name-only", "--no-renames", "--no-color")
    head = "--format=%x1e%H%x1f%an%x1f%aI%x1f%s"
    output = view(worktree, env, *log, head, *revisions, "--", cap=cap)
    commits: list[Commit] = []
    first = False
    for entry in _entries(output):
        if entry.startswith("\x1e"):
            fields = entry[1:].split("\x1f", 3)
            if len(fields) == 4 and _COMMIT.fullmatch(fields[0]):
                commits.append(Commit(*fields, paths=[]))
                first = True
        elif entry and commits:
            commits[-1].paths.append(entry[1:] if first and entry.startswith("\n") else entry)
            first = False
    if output.cut and commits:
        commits.pop()
    return commits, output.cut


@dataclass(frozen=True)
class Pushed:
    """Where a worktree's branch is pushed: `branch` checked out (None: a detached HEAD),
    `upstream` the remote-tracking branch it is compared with (its upstream, else its
    remote's branch of the same name; None: neither), `unpushed` the commits of HEAD that
    are not there (None without an upstream)."""

    branch: str | None
    upstream: str | None
    unpushed: int | None


def push_state(worktree: str | Path, env: dict[str, str]) -> Pushed:
    """Whether the worktree's branch is pushed, from what the repository last fetched or
    pushed: nothing is asked of the remote. Raises GitError."""

    def ask(*args: str) -> str | None:
        code, out, _ = _run(worktree, (*VIEW_FLAGS, *args), CHECK_TIMEOUT, env, lenient=True)
        return (out.strip() or None) if code == 0 else None

    branch = ask("symbolic-ref", "--quiet", "--short", "HEAD")
    if branch is None or not valid_branch(branch):
        return Pushed(None, None, None)
    upstream = ask("rev-parse", "--abbrev-ref", "--symbolic-full-name", "HEAD@{upstream}")
    tip = upstream and resolve_commit(worktree, f"refs/remotes/{upstream}", env)
    if not tip:
        remote = remote_of(worktree, env)
        upstream = f"{remote}/{branch}" if remote else None
        tip = upstream and resolve_commit(worktree, f"refs/remotes/{upstream}", env)
    if not tip:
        return Pushed(branch, None, None)
    return Pushed(branch, upstream, count_commits(worktree, tip, env))


def _entries(output: Output) -> list[str]:
    """The entries of a -z listing; when it was cut, the last (perhaps partial) one is left
    out."""
    entries = output.text.split("\0")
    return entries[:-1] if output.cut else entries


def _paths(output: Output) -> list[str]:
    """The paths of a -z listing; a nested repository's `dir/` is left out."""
    return [path for path in _entries(output) if path and not path.endswith("/")]


def listed_files(
    worktree: str | Path,
    env: dict[str, str],
    path: str | None = None,
    untracked: bool = False,
    cap: int = VIEW_CAP,
) -> tuple[list[str], bool]:
    """The files git knows or would track (`untracked`: only the untracked, not ignored
    ones), sorted, each once; with `path` only that one (or those below it). With whether
    the listing was cut at `cap` bytes."""
    kinds = ("-o",) if untracked else ("-c", "-o")
    args = ("ls-files", *kinds, "--exclude-standard", "-z", "--", *([path] if path else []))
    output = view(worktree, env, *args, cap=cap)
    return sorted(set(_paths(output))), output.cut


def tracked_files(
    worktree: str | Path, env: dict[str, str], cap: int = VIEW_CAP
) -> tuple[list[tuple[str, bool]], bool]:
    """The files in the index: (path, whether it is a submodule); with whether the listing
    was cut at `cap` bytes."""
    output = view(worktree, env, "ls-files", "-c", "-s", "-z", cap=cap)
    found = []
    for entry in _entries(output):
        info, tab, name = entry.partition("\t")
        if tab and name:
            found.append((name, info.split(" ")[0] == SUBMODULE))
    return found, output.cut


@dataclass(frozen=True)
class Change:
    """One tracked file that differs: its status letter (A, M, D, T), added and removed
    lines (None for a binary file), whether it is a submodule (its commit only)."""

    path: str
    status: str
    added: int | None
    removed: int | None
    submodule: bool


def diff_stat(
    worktree: str | Path,
    commit: str,
    env: dict[str, str],
    path: str | None = None,
    cap: int = VIEW_CAP,
) -> tuple[list[Change], bool]:
    """The tracked files that differ between `commit` and the worktree (committed, staged
    and unstaged changes together); with `path` only that one. With whether git's output
    was cut at `cap` bytes."""
    if not _COMMIT.fullmatch(commit):
        raise GitError(f"not a commit id: {commit!r}")
    spec = ("--", *([path] if path else []))
    raw = view(worktree, env, "diff", *DIFF_FLAGS, "--raw", "-z", commit, *spec, cap=cap)
    fields = _entries(raw)
    kinds: dict[str, tuple[str, bool]] = {}
    for i in range(0, len(fields) - 1, 2):
        info = fields[i].lstrip(":").split(" ")
        if len(info) >= 5:
            kinds[fields[i + 1]] = (info[4][:1], SUBMODULE in info[:2])
    counts = view(worktree, env, "diff", *DIFF_FLAGS, "--numstat", "-z", commit, *spec, cap=cap)
    found = []
    for entry in _entries(counts):
        added, _, rest = entry.partition("\t")
        removed, _, name = rest.partition("\t")
        if not name:
            continue
        status, submodule = kinds.get(name, ("M", False))
        binary = added == "-"
        added_n = None if binary else int(added)
        removed_n = None if binary else int(removed)
        found.append(Change(name, status, added_n, removed_n, submodule))
    return found, raw.cut or counts.cut


def status_paths(worktree: str | Path, env: dict[str, str]) -> list[str]:
    """The paths, from the repository's top, whose worktree file may differ from HEAD's: changed,
    staged, deleted or untracked, not ignored. Raises GitError when there are too many to list."""
    args = ("status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames")
    output = view(worktree, env, *args, "--ignore-submodules=all")
    if output.cut:
        raise GitError("git status: too many changed files")
    return [entry[3:] for entry in _entries(output) if len(entry) > 3]


def ignored(worktree: str | Path, path: str, env: dict[str, str]) -> bool:
    """Whether git ignores `path` (from the repository's top)."""
    args = ("--no-pager", "check-ignore", "--quiet", "--", f"./{path}")
    code, _, err = _run(worktree, args, CHECK_TIMEOUT, env, lenient=True)
    if code not in (0, 1):
        raise GitError(f"git check-ignore: {err.strip()}")
    return code == 0


def file_at(
    worktree: str | Path, commit: str, path: str, env: dict[str, str], cap: int
) -> tuple[bytes | None, bool]:
    """The file `path` (from the repository's top) as a checkout of `commit` has it (`env`, of
    view_env, runs no filter driver), None when the commit has no such file; and whether it was
    cut at `cap` bytes."""
    if not _COMMIT.fullmatch(commit):
        raise GitError(f"not a commit id: {commit!r}")
    args = (*VIEW_FLAGS, "cat-file", "--filters", f"{commit}:{path}")
    code, out, _, cut = _run_capped(worktree, args, CHECK_TIMEOUT, env, cap)
    return (out if cut or code == 0 else None), cut


def diff_texts(before: bytes, after: bytes, cap: int = VIEW_CAP) -> str:
    """The unified diff of two contents from its first `@@`; "" when they are equal or binary.
    Raises GitError when it is longer than `cap` bytes."""
    if before == after:
        return ""
    with tempfile.TemporaryDirectory(prefix="agentd-diff-") as folder:
        for name, content in (("a", before), ("b", after)):
            (Path(folder) / name).write_bytes(content)
        flags = ("--no-ext-diff", "--no-textconv", "--no-color", "--unified=3")
        args = (*VIEW_FLAGS, "-c", "core.autocrlf=false", "diff", "--no-index", *flags, "a", "b")
        code, out, err, cut = _run_capped(folder, args, CHECK_TIMEOUT, own_env(), cap)
    if cut or code not in (0, 1):
        raise GitError(f"git diff: {'too long' if cut else err.strip() or 'failed'}")
    _, found, hunks = out.decode("utf-8", "replace").partition("\n@@ ")
    return f"@@ {hunks}" if found else ""


def diff_patch(
    worktree: str | Path, commit: str, path: str, env: dict[str, str], cap: int = VIEW_CAP
) -> Output:
    """The patch of one tracked file between `commit` and the worktree, at most `cap`
    bytes of it (a submodule: its commit change only)."""
    if not _COMMIT.fullmatch(commit):
        raise GitError(f"not a commit id: {commit!r}")
    return view(worktree, env, "diff", *DIFF_FLAGS, "--patch", commit, "--", path, cap=cap)


def patch_bytes(
    worktree: str | Path, commit: str, path: str, env: dict[str, str], cap: int
) -> tuple[bytes, bool]:
    """`diff_patch` as it is, for its hunks (`hunks`), whatever the configuration says of how a
    patch looks; and whether it was cut at `cap` bytes."""
    if not _COMMIT.fullmatch(commit):
        raise GitError(f"not a commit id: {commit!r}")
    looks = ("--patch", "--unified=3", "--inter-hunk-context=0")
    args = (*VIEW_FLAGS, "diff", *DIFF_FLAGS, *looks, commit, "--", path)
    code, out, err, cut = _run_capped(worktree, args, CHECK_TIMEOUT, env, cap)
    if not cut and code != 0:
        raise GitError(f"git diff: {err.strip() or 'failed'}")
    return out, cut


@dataclass(frozen=True)
class Hunk:
    """One hunk of a patch: where it starts in the old file and how many of its lines it has,
    its `@@` line and the lines below, each with its mark and without its newline."""

    start: int
    count: int
    header: bytes
    lines: list[bytes]


_HUNK = re.compile(rb"@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@")


def hunks(patch: bytes) -> list[Hunk]:
    """The hunks of one file's patch, in order."""
    found: list[Hunk] = []
    inside = False
    for line in patch.removesuffix(b"\n").split(b"\n"):
        if match := _HUNK.match(line):
            count = 1 if match[2] is None else int(match[2])
            found.append(Hunk(int(match[1]), count, line, []))
            inside = True
        elif line.startswith(b"diff --git "):
            inside = False
        elif inside:
            found[-1].lines.append(line)
    return found


def with_hunks(before: bytes, chosen: list[Hunk]) -> bytes:
    """`before`, the old file, with only these hunks of its patch, in order. Raises GitError when
    they are not of a patch of it."""
    lines = _lines(before)
    done: list[bytes] = []
    at = 0
    for hunk in chosen:
        start = hunk.start - 1 if hunk.count else hunk.start  # with no old line: after that one
        old: list[bytes] = []
        new: list[bytes] = []
        sides: tuple[list[bytes], ...] = ()
        for line in hunk.lines:
            if line.startswith(b"\\"):  # no newline at the end of the file
                for side in sides:
                    side[-1] = side[-1].removesuffix(b"\n")
                continue
            sides = {b"-": (old,), b"+": (new,)}.get(line[:1], (old, new))
            for side in sides:
                side.append(line[1:] + b"\n")
        if start < at or lines[start : start + hunk.count] != old:
            raise GitError("the hunks are not of this file")
        done += [*lines[at:start], *new]
        at = start + hunk.count
    return b"".join([*done, *lines[at:]])


def _lines(data: bytes) -> list[bytes]:
    """Its lines as git sees them, which end in a newline only, each with it."""
    parts = data.split(b"\n")
    return [part + b"\n" for part in parts[:-1]] + ([parts[-1]] if parts[-1] else [])


# -- writing one file of a worktree (code_view.revert_file) ----------------------------------

FILE_MODES = frozenset({"100644", "100755", "120000"})  # a file, an executable, a link


def tree_entry(
    worktree: str | Path, commit: str, path: str, env: dict[str, str]
) -> tuple[str, str] | None:
    """How `commit` has `path`: (mode, object id); None when it has no such entry."""
    if not _COMMIT.fullmatch(commit):
        raise GitError(f"not a commit id: {commit!r}")
    output = view(worktree, env, "ls-tree", "-z", "--full-tree", commit, "--", path)
    for entry in _entries(output):
        info, _, name = entry.partition("\t")
        fields = info.split(" ")
        if name == path and len(fields) == 3:
            return fields[0], fields[2]
    return None


def store_blob(worktree: str | Path, data: bytes, env: dict[str, str]) -> str:
    """Write `data` to the repository's object store as it is (no filter): its object id."""
    found = feed(worktree, env, "hash-object", "-w", "--no-filters", "--stdin", data=data)
    oid = found.decode().strip()
    if not _COMMIT.fullmatch(oid):
        raise GitError(f"git hash-object: {oid!r}")
    return oid


def is_blob(worktree: str | Path, oid: str, env: dict[str, str]) -> bool:
    """Whether the repository has the blob `oid`."""
    if not _COMMIT.fullmatch(oid):
        return False
    code, out, _ = _run(worktree, (*VIEW_FLAGS, "cat-file", "-t", oid), CHECK_TIMEOUT, env, True)
    return code == 0 and out.strip() == "blob"


def put_entry(worktree: str | Path, path: str, mode: str, oid: str, env: dict[str, str]) -> None:
    """Write the worktree's file `path` as the blob `oid` with `mode` (FILE_MODES), by git
    from an index of its own that is thrown away after: the worktree's index is left as it
    is. Git writes no file through a link in the path's directories. With `env` from
    view_env, no filter runs."""
    if mode not in FILE_MODES or not _COMMIT.fullmatch(oid):
        raise GitError(f"not a file's entry: {mode} {oid}")
    with tempfile.TemporaryDirectory(prefix="agentd-index-") as folder:
        scratch = env | {"GIT_INDEX_FILE": str(Path(folder) / "index")}
        line = f"{mode} {oid}\t".encode() + os.fsencode(path) + b"\0"
        feed(worktree, scratch, "update-index", "--add", "-z", "--index-info", data=line)
        args = ("checkout-index", "--force", "-z", "--stdin")
        feed(worktree, scratch, *args, data=os.fsencode(path) + b"\0")


def choose_files(worktree: str | Path, paths: list[str], env: dict[str, str]) -> None:
    """Put these files in the index of `env` (GIT_INDEX_FILE) as the worktree has them, or take
    out those it no longer has, as `git add` does: the project's filters run."""
    listed = b"".join(os.fsencode(path) + b"\0" for path in paths)
    feed(
        worktree,
        env,
        "update-index",
        "--add",
        "--remove",
        "--replace",
        "-z",
        "--stdin",
        data=listed,
    )


def choose_blob(worktree: str | Path, path: str, mode: str, oid: str, env: dict[str, str]) -> None:
    """Put the blob `oid` as `path` in the index of `env` (GIT_INDEX_FILE)."""
    line = f"{mode} {oid}\t".encode() + os.fsencode(path) + b"\0"
    feed(worktree, env, "update-index", "--add", "-z", "--index-info", data=line)


def filtered(worktree: str | Path, path: str, env: dict[str, str]) -> bool:
    """Whether the attributes name a filter driver for `path` (Git LFS, say): what is committed
    is then not what the file holds."""
    out = feed(worktree, env, "check-attr", "-z", "filter", "--", path)
    return out.split(b"\0")[2:3] not in ([b"unspecified"], [b"unset"])
