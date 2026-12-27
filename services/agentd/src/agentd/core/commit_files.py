"""Committing the files and hunks the owner chooses in a chat's worktree (ADR 0026), whatever its
automation profile says of commits.

The code view (code_view.py) counts from the chat's base; a commit is made of what differs from
HEAD, so what is not committed has a view of its own here. Each file has a `version`: the branch's
commit and the file's state on disk. A commit names the version of each file it takes, and one
that changed since is refused: nothing is committed that the owner has not seen.

A commit is built in an index of its own (git.commit_chosen): what is not chosen stays as it is,
also what an agent staged. Unlike a commit that cuadrilla makes by itself (git_steps.py), it takes
a new file whose name says that it holds a secret when that one is chosen: the view marks it
(`secret`). The task folder is no part of the work, as there.
"""

from __future__ import annotations

import hashlib
import os
from dataclasses import replace
from typing import Any

from .. import copies, git, repo_trees, task_workflow
from ..errors import OrchestratorError
from ..models import Agent
from . import git_steps
from .code_view import (
    LIST_BYTES,
    MAX_CHANGED,
    MAX_FILE_BYTES,
    MAX_PATCH_BYTES,
    MAX_PATCH_LINES,
    Facade,
    Worktree,
    _guarded,
    _known,
    _new_file_patch,
    _others,
    _placed,
    _repos,
    _untracked_stat,
    _worktree,
    checked_path,
    is_binary,
    read_entry,
)

MAX_MESSAGE = 10_000  # characters of a commit's message
AGAIN = "look at the changes again"


def _at(tree: Worktree, index: str) -> Worktree:
    """The worktree read with the index `index` in place of its own (git.head_index)."""
    return replace(tree, env=tree.env | {"GIT_INDEX_FILE": index})


def _head(tree: Worktree) -> str:
    return git.git(tree.root, "rev-parse", "HEAD", timeout=git.CHECK_TIMEOUT, env=tree.env)


def _version(tree: Worktree, head: str, path: str, submodule: bool = False) -> str:
    """The file's state on disk over the commit `head`, without reading it."""
    try:
        info = os.lstat(tree.root / path)
        state = (info.st_mode, info.st_size, info.st_mtime_ns, info.st_ctime_ns, info.st_ino)
    except FileNotFoundError, NotADirectoryError:
        state = ()
    if submodule:  # its directory says nothing of the commit it has checked out
        moved = git.patch_bytes(tree.root, head, path, tree.env, MAX_PATCH_BYTES)[0]
        state = (moved.decode("utf-8", "replace"),)
    return hashlib.sha256(repr((head, state)).encode()).hexdigest()[:32]


def _rows(tree: Worktree, head: str) -> tuple[dict[str, dict[str, Any]], bool]:
    """The files that differ from `head`, by path, but for `version`, and an untracked one's
    counts; and whether a listing was cut. `tree` reads HEAD's index (_at)."""
    changes, cut = git.diff_stat(tree.root, head, tree.env, cap=LIST_BYTES)
    rows: dict[str, dict[str, Any]] = {}
    for change in changes:
        row = {"path": change.path, "status": change.status, "added": change.added}
        row.update(removed=change.removed, binary=change.added is None, too_large=False)
        rows[change.path] = {**row, "untracked": False, "submodule": change.submodule}
    others, others_cut = _others(tree)
    rows |= {path: {"path": path, "untracked": True, "submodule": False} for path in others}
    own = f"{git_steps.TASKS}/"
    return {p: rows[p] for p in sorted(rows) if not p.startswith(own)}, cut or others_cut


def _branch(tree: Worktree) -> str:
    return (tree.repo.branch if tree.repo else tree.agent.branch) or ""


def _uncommitted(tree: Worktree, room: int) -> dict[str, Any]:
    """One repository's part of code_uncommitted, with at most `room` files."""
    with git.head_index(tree.root, tree.env) as index:
        own = _at(tree, index)
        head = _head(own)
        rows, cut = _rows(own, head)
        secrets = set(git.new_secrets(own.root, copies.SECRETS, own.env))
        files = []
        for path in list(rows)[:room]:
            # Taken before the file is read: a change meanwhile makes the version an old one.
            version = _version(own, head, path, rows[path]["submodule"])
            row = _untracked_stat(own, path) if rows[path]["untracked"] else rows[path]
            shown = {"submodule": False, **row, "path": f"{tree.prefix}{path}"}
            files.append({**shown, "version": version, "secret": path in secrets})
    return {
        "name": tree.repo.name if tree.repo else None,
        "branch": _branch(tree),
        "files": files,
        "total": None if cut else len(rows),
        "truncated": cut or len(rows) > len(files),
    }


@_guarded
def code_uncommitted(orch: Facade, agent_id: str) -> dict[str, Any]:
    """What is not committed in the agent's worktree, staged or not, and untracked files that are
    not ignored: {agent_id, message, repos, unreadable, max_files}. `message`: a commit's,
    drafted from the chat. `repos`: [{name (null: the project is one repository), branch, files,
    total (null when a listing was cut), truncated}], in a folder of several those the chat
    changed. A file is as in code_changes, with its `version`, which commit_files asks for, and
    `secret`: a new file whose name says that it holds one. At most MAX_CHANGED files in all.
    A folder without Git has no repository, so nothing to commit."""
    tree = _worktree(orch, agent_id)
    trees, unreadable = _repos(orch, tree, changed=True) if tree.copy else ([tree], [])
    repos: list[dict[str, Any]] = []
    for each in trees:
        room = MAX_CHANGED - sum(len(repo["files"]) for repo in repos)
        repos.append(_uncommitted(each, room))
    lead = task_workflow.chat_lead(orch.store, agent_id) or tree.agent
    return {
        "agent_id": tree.agent.id,
        "message": git_steps.drafted(orch.store, lead),
        "repos": repos,
        "unreadable": unreadable,
        "max_files": MAX_CHANGED,
    }


def _in_git(orch: Facade, agent_id: str, shown: str) -> tuple[Worktree, str]:
    tree, path = _placed(orch, agent_id, shown)
    if tree.copy:
        raise OrchestratorError(f"{shown} is in no Git repository: it cannot be committed")
    return tree, path


def _patch(tree: Worktree, head: str, path: str) -> tuple[bytes, bool]:
    """A tracked file's patch over `head`, and whether it is longer than what is shown."""
    patch, cut = git.patch_bytes(tree.root, head, path, tree.env, MAX_PATCH_BYTES)
    lines = patch.split(b"\n")
    if len(lines) > MAX_PATCH_LINES + 1:
        return b"\n".join(lines[:MAX_PATCH_LINES]) + b"\n", True
    return patch, cut


def _splits(tree: Worktree, row: dict[str, Any], path: str, cut: bool) -> bool:
    """Whether some of the file's hunks can be committed without the others: a changed text file
    shown in full, which no filter changes on its way into a commit."""
    plain = row["status"] == "M" and not row["submodule"] and not row["binary"]
    return plain and not cut and not git.filtered(tree.root, path, tree.env)


@_guarded
def code_hunks(orch: Facade, agent_id: str, path: Any) -> dict[str, Any]:
    """One file of code_uncommitted with its hunks: {path, version, binary, too_large, submodule,
    hunks: [{index, header, lines, added, removed}], splits, truncated, max_lines, max_bytes}.
    `splits`: whether commit_files takes some of the hunks (`index`) and leaves the others; else
    only the whole file. A binary or too large file has no hunks."""
    shown = checked_path(path)
    tree, path = _in_git(orch, agent_id, shown)
    with git.head_index(tree.root, tree.env) as index:
        own = _at(tree, index)
        head = _head(own)
        changes = git.diff_stat(own.root, head, own.env, path, LIST_BYTES)[0]
        change = next((change for change in changes if change.path == path), None)
        submodule = change is not None and change.submodule
        answer: dict[str, Any] = {"path": shown, "version": _version(own, head, path, submodule)}
        answer.update(binary=False, too_large=False, submodule=submodule, hunks=[])
        answer.update(splits=False, truncated=False)
        answer.update(max_lines=MAX_PATCH_LINES, max_bytes=MAX_PATCH_BYTES)
        if change is not None:
            row = {"status": change.status, "submodule": submodule, "binary": change.added is None}
            if row["binary"]:
                return {**answer, "binary": True}
            patch, cut = _patch(own, head, path)
            answer["splits"] = _splits(own, row, path, cut)
        elif _known(own, path, untracked=True):
            entry = read_entry(own.root, path, MAX_FILE_BYTES + 1)
            if entry.kind == "file" and is_binary(entry.data):
                return {**answer, "binary": True}
            if entry.size > MAX_FILE_BYTES:
                return {**answer, "too_large": True}
            lines = _new_file_patch(path, entry).encode().split(b"\n")
            cut = len(lines) > MAX_PATCH_LINES + 1
            patch = b"\n".join(lines[:MAX_PATCH_LINES] if cut else lines)
        else:
            raise OrchestratorError(f"{shown} has nothing to commit")
    found = git.hunks(patch)
    answer["splits"] = answer["splits"] and len(found) > 1
    answer["hunks"] = [
        {
            "index": index,
            "header": hunk.header.decode("utf-8", "replace"),
            "lines": [line.decode("utf-8", "replace") for line in hunk.lines],
            "added": sum(line.startswith(b"+") for line in hunk.lines),
            "removed": sum(line.startswith(b"-") for line in hunk.lines),
        }
        for index, hunk in enumerate(found)
    ]
    return {**answer, "truncated": cut}


def _chosen(files: Any) -> dict[str, tuple[str, list[int] | None]]:
    """`files` as commit_files is given it, checked: by path its version and its hunks."""
    if not isinstance(files, list) or not files:
        raise OrchestratorError("choose at least one file to commit")
    chosen: dict[str, tuple[str, list[int] | None]] = {}
    for each in files:
        if not isinstance(each, dict):
            raise OrchestratorError("each file must be {path, version, hunks}")
        path, version, hunks = checked_path(each.get("path")), each.get("version"), None
        if path in chosen:
            raise OrchestratorError(f"{path} is named twice")
        if not isinstance(version, str) or not version:
            raise OrchestratorError(f"the version of {path} is required")
        if each.get("hunks") is not None:
            hunks = each["hunks"]
            if not isinstance(hunks, list) or not hunks or any(type(n) is not int for n in hunks):
                raise OrchestratorError(f"the hunks of {path} must be a list of their numbers")
            hunks = sorted(set(hunks))
        chosen[path] = version, hunks
    return chosen


def _choose_hunks(tree: Worktree, head: str, path: str, row: dict[str, Any], picked: list[int]):
    """Put the file with only these hunks in the index; its mode stays HEAD's. False: they are
    all of them, so the file is taken whole."""
    if row["untracked"]:  # shown as one hunk (code_hunks), which is all of it
        if picked != [0]:
            raise OrchestratorError(f"{path} can only be committed whole")
        return False
    patch, cut = _patch(tree, head, path)
    found = git.hunks(patch)
    if picked[0] < 0 or picked[-1] >= len(found):
        raise OrchestratorError(f"{path} has no such hunk: {AGAIN}")
    if len(picked) == len(found) and not cut:
        return False
    if not _splits(tree, row, path, cut):
        raise OrchestratorError(f"{path} can only be committed whole")
    entry = git.tree_entry(tree.root, head, path, tree.env)
    if entry is None:
        raise OrchestratorError(f"{path} changed meanwhile: {AGAIN}")
    mode, oid = entry
    before = git.feed(tree.root, tree.env, "cat-file", "blob", oid)
    after = git.with_hunks(before, [found[n] for n in picked])
    git.choose_blob(tree.root, path, mode, git.store_blob(tree.root, after, tree.env), tree.env)
    return True


def _choose(tree: Worktree, index: str, chosen: dict[str, tuple[str, list[int] | None]]) -> None:
    """Put the chosen files, by their path in the repository, in the index of the commit."""
    own = _at(tree, index)
    head = _head(own)
    rows = _rows(own, head)[0]

    def unchanged() -> None:
        for path, (version, _) in chosen.items():
            row = rows.get(path)
            if row is None or _version(own, head, path, row["submodule"]) != version:
                raise OrchestratorError(
                    f"{tree.prefix}{path} or the branch changed since you saw it: {AGAIN}"
                )

    unchanged()
    whole = [
        path
        for path, (_, picked) in chosen.items()
        if picked is None or not _choose_hunks(own, head, path, rows[path], picked)
    ]
    git.choose_files(own.root, whole, git.own_env() | {"GIT_INDEX_FILE": index})
    unchanged()  # nor while it was read


@_guarded
def commit_files(orch: Facade, agent_id: str, message: Any, files: Any) -> dict[str, Any]:
    """Commit the chosen files of code_uncommitted, all of one repository, on the chat's branch:
    `files` is [{path, version, hunks}], `hunks` the numbers of those to take (code_hunks),
    without it the whole file. The rest stays in the worktree. {commit, branch, repo, files (how
    many)}. A file that is no longer at its version is refused, and then nothing is committed.
    The chat gets a line."""
    if not isinstance(message, str) or not message.strip() or "\0" in message:
        raise OrchestratorError("write a message for the commit")
    if len(message) > MAX_MESSAGE:
        raise OrchestratorError(f"the message is longer than {MAX_MESSAGE} characters")
    message = message.strip()
    chosen = _chosen(files)
    tree, _ = _in_git(orch, agent_id, next(iter(chosen)))
    if other := next((path for path in chosen if not path.startswith(tree.prefix)), None):
        raise OrchestratorError(f"{other} is not in {tree.prefix[:-1]}: commit one at a time")
    inner = {path.removeprefix(tree.prefix): each for path, each in chosen.items()}
    branch = _branch(tree)
    made = git.commit_chosen(tree.root, branch, message, lambda index: _choose(tree, index, inner))
    if made is None:
        raise OrchestratorError("there is nothing to commit in these files")
    head, count = made
    if tree.repo:
        repo_trees.measure(orch.store, [tree.repo])
    _tell(orch, tree, head, count, message)
    name = tree.repo.name if tree.repo else None
    return {"commit": head, "branch": branch, "repo": name, "files": count}


def _tell(orch: Facade, tree: Worktree, head: str, count: int, message: str) -> None:
    lead: Agent | None = task_workflow.chat_lead(orch.store, tree.agent.id)
    if lead is None:
        return
    files = "1 file" if count == 1 else f"{count} files"
    where = f" in {tree.repo.name}" if tree.repo else ""
    subject = message.splitlines()[0]
    git_steps.tell(
        orch.store,
        lead,
        f"You committed {files} on `{_branch(tree)}`{where} ({head[:12]}): {subject}",
    )
