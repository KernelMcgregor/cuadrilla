"""The repository's host, for the ending of a workflow that opens a pull request
(core/step_end.py): push a branch to the remote, and find or open its pull request with the
GitHub CLI (`gh`), signed in as you. Nothing here holds a token: git and `gh` use your own
sign-ins, as the desktop app's pull requests do.

Every failure raises HostError with git's or `gh`'s reason.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

from . import git

PUSH_SECONDS = 300.0  # a push runs the repository's hooks and may send much
GH_SECONDS = 120.0
# Where `gh` usually is when the service's PATH lacks it (a launchd agent's is short).
GH_PLACES = ("/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh")


class HostError(RuntimeError):
    """The host could not be reached or refused; the message says why."""


def push(worktree: str | Path, remote_name: str, branch: str) -> None:
    """Push the branch to the remote under the same name. Raises HostError."""
    args = ("push", "--quiet", remote_name, f"refs/heads/{branch}:refs/heads/{branch}")
    try:
        git.git(worktree, *args, timeout=PUSH_SECONDS)
    except git.GitError as exc:
        raise HostError(f"the branch `{branch}` could not be pushed: {exc}") from None


def gh() -> str:
    """The GitHub CLI's path. Raises HostError when it is not installed."""
    found = shutil.which("gh") or next((p for p in GH_PLACES if os.access(p, os.X_OK)), None)
    if found is None:
        raise HostError(
            "the GitHub CLI (`gh`) is not installed: install it and sign in with `gh auth login`"
        )
    return found


def _gh(worktree: str | Path, *args: str, text: str | None = None) -> str:
    try:
        done = subprocess.run(
            [gh(), *args],
            cwd=worktree,
            input=text,
            capture_output=True,
            text=True,
            timeout=GH_SECONDS,
            check=False,
        )
    except subprocess.TimeoutExpired:
        raise HostError(f"`gh {args[0]} {args[1]}` gave no answer in {GH_SECONDS:g} s") from None
    except OSError as exc:
        raise HostError(f"`gh` could not run: {exc}") from None
    if done.returncode != 0:
        reason = (done.stderr or done.stdout).strip().splitlines()
        raise HostError(f"`gh {args[0]} {args[1]}` failed: {reason[-1] if reason else 'no reason'}")
    return done.stdout


def protected(worktree: str | Path, branch: str) -> bool:
    """Whether the host protects the branch. Raises HostError when it cannot be asked (no `gh`,
    no sign-in, a host other than GitHub, a branch it does not have)."""
    out = _gh(worktree, "api", f"repos/{{owner}}/{{repo}}/branches/{branch}", "--jq", ".protected")
    if out.strip() not in ("true", "false"):
        raise HostError(f"`gh api` gave no answer about `{branch}`")
    return out.strip() == "true"


def open_pull_request(worktree: str | Path, branch: str) -> str | None:
    """The address of the open pull request of the branch; None: it has none. Raises
    HostError."""
    out = _gh(worktree, "pr", "list", "--head", branch, "--state", "open", "--json", "url")
    try:
        found = json.loads(out or "[]")
    except ValueError:
        raise HostError("`gh pr list` gave an answer that is not JSON") from None
    return str(found[0]["url"]) if found else None


def new_pull_request(worktree: str | Path, branch: str, base: str, title: str, body: str) -> str:
    """Open a pull request of the branch into `base`: its address. Raises HostError."""
    args = ("pr", "create", "--head", branch, "--base", base, "--title", title)
    out = _gh(worktree, *args, "--body-file", "-", text=body)
    lines = [line for line in out.splitlines() if line.startswith("http")]
    return lines[-1] if lines else out.strip()
