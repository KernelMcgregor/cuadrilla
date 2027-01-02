"""Running the commands that check a chat's work: a workflow's rules (core/step_check.py), what *done*
means (core/done_check.py), and the one that sets up a worktree (core/worktree_setup.py). A command passes when it exits with 0 within COMMAND_SECONDS;
one that cannot run has failed."""

from __future__ import annotations

import contextlib
import os
import signal
import subprocess
from pathlib import Path

from .. import git, repo_trees, rules
from ..models import Agent
from ..store import Store

COMMAND_SECONDS = 1800.0


def run_command(
    command: str, cwd: str, log: Path, seconds: float, env: dict[str, str] | None = None
) -> int | None:
    """Run `command` with the shell in `cwd`, its output in `log`: its exit code, None when it
    took longer than `seconds` and was ended. What it leaves running is ended too. `env`: its
    environment, None for this process's."""
    log.parent.mkdir(parents=True, exist_ok=True)
    with open(log, "w", encoding="utf-8") as out:
        proc = subprocess.Popen(
            ["/bin/sh", "-c", command],
            cwd=cwd,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=out,
            stderr=out,
            start_new_session=True,
        )
        try:
            return proc.wait(timeout=seconds)
        except subprocess.TimeoutExpired:
            return None
        finally:
            with contextlib.suppress(ProcessLookupError, PermissionError):
                os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()


def commands_of(
    store: Store, lead: Agent | None, tree: Agent | None, cwd: str
) -> list[tuple[str, str]]:
    """The project's checks, as its default branch has them, each with where it runs (`tree`: the
    agent whose worktree has the work). In a folder
    of several repositories: those of each repository the work changed in
    its worktree, and for one that names none the folder's own, in the workspace; while it changed
    none, those of every repository that names some. Raises RuleError."""
    project = store.get_project(lead.project) if lead and lead.project else None
    if project is None:
        raise rules.RuleError("the chat has no project")
    owner = None if project.git else tree
    trees = repo_trees.read(store, owner) if owner else []
    if not owner or not trees:
        return [(command, cwd) for command in rules.checks(project.path, project.git)]
    try:
        changed = [tree for tree in trees if repo_trees.touched(tree)]
    except git.GitError as exc:
        raise rules.RuleError(f"the changes cannot be read: {exc}") from None
    found = []
    for tree in changed or trees:
        own, where = rules.settings(str(tree.repo))
        shared = [] if own.checks else rules.settings(project.path, with_git=False)[0].checks
        if changed and not own.checks and not shared:
            raise rules.RuleError(
                f"{tree.name} names no checks (`checks` in {where}), nor does the folder"
            )
        found += [(command, str(tree.path)) for command in own.checks]
        found += [(command, cwd) for command in shared]
    if not found:
        raise rules.RuleError("no repository of the folder names checks, nor does the folder")
    return list(dict.fromkeys(found))


def run_one(command: str, cwd: str, log: Path) -> str | None:
    """Run the command in `cwd`, its output in `log`: why it failed; None: it passed."""
    try:
        code = run_command(command, cwd, log, COMMAND_SECONDS)
    except OSError as exc:
        return f"`{command}` could not run: {exc}"
    if code == 0:
        return None
    how = f"took over {COMMAND_SECONDS / 60:g} minutes" if code is None else f"exit {code}"
    return f"`{command}` failed ({how}), its output is in `{log}`"
