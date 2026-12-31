"""What a chat's lead reads of the project's Git in the owner's checkouts (#785): the status, the
log and a diff, of one repository or of each. Reading changes nothing and never asks; no hook, filter
or external diff of the repository runs. The `orch` server gives it to every program that can lead,
also one whose turn may run no command.

An answer is short enough for a turn: what doesn't fit is cut, and says so.
"""

from __future__ import annotations

from typing import Any

from .. import git
from ..errors import OrchestratorError
from ..redact import redact, redact_diff
from . import new_pull
from .chats import Facade
from .new_pull import Repo

STATUS, LOG, DIFF = "status", "log", "diff"
READS = (STATUS, LOG, DIFF)
CHARS = 16_000  # of what the repositories give together
COMMITS = 200  # of one repository
FILES = 100  # listed of one repository
CUT = "cut here: ask for one repository, or a `path`"


def read_git(
    orch: Facade,
    agent_id: str,
    what: str,
    repos: list[str] | None = None,
    ref: str = "",
    base: str = "",
    path: str = "",
    since: str = "",
    limit: int = 30,
) -> dict[str, Any]:
    """{repository: what was read, or {error}} (the read_git tool's docstring in mcp_server.py).
    Branches of the remote are as last fetched."""
    agent = orch.agent(agent_id)
    if agent.project is None:
        raise OrchestratorError("only an agent of a project reads its repositories")
    if what not in READS:
        raise OrchestratorError(f"what must be one of: {', '.join(READS)}")
    if "\0" in ref + base + path + since:
        raise OrchestratorError("ref, base, path and since are texts")
    every = new_pull.repos_of(orch, agent.project)
    chosen = [new_pull.named(every, name) for name in dict.fromkeys(repos)] if repos else every
    room = CHARS // len(chosen)
    found: dict[str, Any] = {}
    for repo in chosen:
        try:
            if what == STATUS:
                read = _status(repo)
            elif what == LOG:
                read = _log(repo, ref, base, path, since, max(1, min(limit, COMMITS)), room)
            else:
                read = _diff(repo, ref, base, path, room)
        except (git.GitError, OSError) as exc:
            read = {"error": redact(str(exc))}
        found[new_pull.name_of(repo)] = read
    return found


def _commit(repo: Repo, name: str, env: dict[str, str]) -> str:
    """The commit a revision names: a branch here, else the remote's, a tag or a commit's id."""
    tops = ["refs/heads", *([f"refs/remotes/{repo.remote}"] if repo.remote else [])]
    named = [f"{top}/{name}" for top in tops] if name != "HEAD" else []  # `origin/HEAD` is another
    for each in (*named, name):
        if found := git.resolve_commit(repo.path, each, env):
            return found
    raise git.GitError(f"there is no branch or commit `{name}`")


def _status(repo: Repo) -> dict[str, Any]:
    env = git.view_env(repo.path)
    args = ("status", "--porcelain=v1", "--branch", "--untracked-files=all", "--no-renames")
    lines = git.view(repo.path, env, *args).text.splitlines()
    head, changes = lines[0].removeprefix("## ") if lines else "", lines[1:]
    read: dict[str, Any] = {
        "branch": git.head_branch(repo.path),
        "status": redact(head),  # `develop...origin/develop [ahead 1]`
        "changes": [redact(line) for line in changes[:FILES]],
    }
    if len(changes) > FILES:
        read["more"] = f"{len(changes) - FILES} more changed files"
    if git.merging(repo.path):
        read["unfinished"] = "a merge"
    return read


def _log(
    repo: Repo, ref: str, base: str, path: str, since: str, limit: int, room: int
) -> dict[str, Any]:
    env = git.view_env(repo.path)
    tip = _commit(repo, ref, env) if ref else _commit(repo, "HEAD", env)
    span = [tip, *(["--not", _commit(repo, base, env)] if base else [])]
    when = [f"--since={since}"] if since else []
    below = ["--", *([path] if path else [])]
    form = "--format=%h %ad %an: %s"
    args = ("log", f"--max-count={limit}", "--date=short", "--no-show-signature", form)
    text = redact(git.view(repo.path, env, *args, *when, *span, *below).text)
    total = git.view(repo.path, env, "rev-list", "--count", *when, *span, *below).text.strip()
    lines, used = [], 0
    for line in text.splitlines():
        used += len(line)
        if used > room:
            break
        lines.append(line)
    return {"commits": lines, "total": int(total)}


def _diff(repo: Repo, ref: str, base: str, path: str, room: int) -> dict[str, Any]:
    env = git.view_env(repo.path)
    below = ["--", *([path] if path else [])]
    if base:
        tip = _commit(repo, ref or "HEAD", env)
        span = [f"{_commit(repo, base, env)}...{tip}"]
    elif ref:  # what that one commit, or the last one of the branch, changed
        span = [_commit(repo, ref, env)]
    else:
        span = ["HEAD"]
    how = ("show", "--format=", "--first-parent") if ref and not base else ("diff",)
    stat = git.view(repo.path, env, *how, *git.DIFF_FLAGS, "--stat=100", *span, *below).text
    patch = redact_diff(git.view(repo.path, env, *how, *git.DIFF_FLAGS, *span, *below).text)
    read: dict[str, Any] = {"stat": redact(stat.strip())[:room], "patch": patch}
    left = max(0, room - len(read["stat"]))
    if len(patch) > left:
        read["patch"] = patch[: patch.rfind("\n", 0, left) + 1]
        read["cut"] = CUT
    if not ref and not base:
        new = git.view(repo.path, env, "ls-files", "--others", "--exclude-standard", *below).text
        if names := new.splitlines():
            read["new_files"] = [redact(name) for name in names[:FILES]]
    return read
