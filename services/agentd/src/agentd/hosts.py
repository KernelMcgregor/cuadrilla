"""The repository's host, for the ending of a workflow that opens a pull request
(core/step_end.py), the Git steps of an automation profile (core/git_deliver.py), Open PR
(core/open_pr.py) and New pull request (core/new_pull.py): push a branch to the remote, and find or
open its pull request with the host's CLI, signed in as you: the GitHub CLI (`gh`), or the GitLab
CLI (`glab`) when the remote is on GitLab (a merge request there). Nothing here holds a token: git,
`gh` and `glab` use your own sign-ins, as the desktop app's pull requests do.

Every failure raises HostError with git's or the CLI's reason.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote

from . import git

PUSH_SECONDS = 300.0  # a push runs the repository's hooks and may send much
GH_SECONDS = 120.0
# Where `gh` and `glab` usually are when the service's PATH lacks them (a launchd agent's is short).
GH_PLACES = ("/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh")
GLAB_PLACES = ("/opt/homebrew/bin/glab", "/usr/local/bin/glab", "/usr/bin/glab")
# The host of a remote URL: `git@host:path`, `https://user@host:443/path`, `ssh://git@host/path`.
_HOST = re.compile(r"^(?:[a-z][a-z0-9+.-]*://)?(?:[^@/\s]+@)?([^:/\s]+)", re.IGNORECASE)
# GitLab's merge request states, as `gh` says a pull request's. A locked one is closed for discussion
# and can't be merged or reopened from here, so it counts as closed.
_GITLAB_STATES = {"opened": "OPEN", "merged": "MERGED", "closed": "CLOSED", "locked": "CLOSED"}


class HostError(RuntimeError):
    """The host could not be reached or refused; the message says why."""


def push(worktree: str | Path, remote_name: str, branch: str) -> None:
    """Push the branch to the remote under the same name. Raises HostError."""
    args = ("push", "--quiet", remote_name, f"refs/heads/{branch}:refs/heads/{branch}")
    try:
        git.git(worktree, *args, timeout=PUSH_SECONDS)
    except git.GitError as exc:
        raise HostError(f"the branch `{branch}` could not be pushed: {exc}") from None


def on_gitlab(worktree: str | Path) -> bool:
    """Whether the repository's remote (git.remote_of) is on GitLab: `gitlab.com`, or a host with
    a `gitlab` label (`gitlab.example.com`), as the desktop app reads it (main/forge.ts). Anything
    else, a remote that can't be read included, is GitHub's, as it was before GitLab."""
    try:
        remote = git.remote_of(worktree)
        if remote is None:
            return False
        url = git.git(worktree, "remote", "get-url", remote, timeout=git.CHECK_TIMEOUT)
    except git.GitError:
        return False
    found = _HOST.match(url.strip())
    host = found.group(1).lower() if found else ""
    return host == "gitlab.com" or "gitlab" in host.split(".")


def name_of(worktree: str | Path) -> str | None:
    """GitHub or GitLab, when the remote is on either by its address: their CLI can say what it
    protects. None: another host, or no remote."""
    try:
        remote = git.remote_of(worktree)
        url = git.git(worktree, "remote", "get-url", remote or "", timeout=git.CHECK_TIMEOUT)
    except git.GitError:
        return None
    found = _HOST.match(url.strip())
    labels = found.group(1).lower().split(".") if found else []
    return "GitHub" if "github" in labels else "GitLab" if "gitlab" in labels else None


def _cli(name: str, what: str, places: tuple[str, ...]) -> str:
    found = shutil.which(name) or next((p for p in places if os.access(p, os.X_OK)), None)
    if found is None:
        raise HostError(
            f"the {what} CLI (`{name}`) is not installed: install it and sign in with "
            f"`{name} auth login`"
        )
    return found


def gh() -> str:
    """The GitHub CLI's path. Raises HostError when it is not installed."""
    return _cli("gh", "GitHub", GH_PLACES)


def glab() -> str:
    """The GitLab CLI's path. Raises HostError when it is not installed."""
    return _cli("glab", "GitLab", GLAB_PLACES)


def _run(
    name: str, path: str, worktree: str | Path, args: tuple[str, ...], text: str | None
) -> str:
    said = f"`{name} {args[0]} {args[1]}`"
    try:
        done = subprocess.run(
            [path, *args],
            cwd=worktree,
            input=text,
            capture_output=True,
            text=True,
            timeout=GH_SECONDS,
            check=False,
        )
    except subprocess.TimeoutExpired:
        raise HostError(f"{said} gave no answer in {GH_SECONDS:g} s") from None
    except OSError as exc:
        raise HostError(f"`{name}` could not run: {exc}") from None
    if done.returncode != 0:
        reason = (done.stderr or done.stdout).strip().splitlines()
        raise HostError(f"{said} failed: {reason[-1] if reason else 'no reason'}")
    return done.stdout


def _gh(worktree: str | Path, *args: str, text: str | None = None) -> str:
    return _run("gh", gh(), worktree, args, text)


def _glab(worktree: str | Path, *args: str) -> str:
    return _run("glab", glab(), worktree, args, None)


def _glab_json(worktree: str | Path, *args: str) -> object:
    try:
        return json.loads(_glab(worktree, *args) or "null")
    except ValueError:
        raise HostError(f"`glab {args[0]} {args[1]}` gave an answer that is not JSON") from None


def protected(worktree: str | Path, branch: str) -> bool:
    """Whether the host protects the branch. Raises HostError when it cannot be asked (no `gh`
    or `glab`, no sign-in, a host other than GitHub and GitLab, a branch it does not have)."""
    if on_gitlab(worktree):
        found = _glab_json(worktree, "api", f"projects/:id/repository/branches/{quote(branch, '')}")
        answer = found.get("protected") if isinstance(found, dict) else None
        if not isinstance(answer, bool):
            raise HostError(f"`glab api` gave no answer about `{branch}`")
        return answer
    out = _gh(worktree, "api", f"repos/{{owner}}/{{repo}}/branches/{branch}", "--jq", ".protected")
    if out.strip() not in ("true", "false"):
        raise HostError(f"`gh api` gave no answer about `{branch}`")
    return out.strip() == "true"


def open_pull_request(worktree: str | Path, branch: str) -> str | None:
    """The address of the open pull request of the branch; None: it has none. Raises
    HostError."""
    if on_gitlab(worktree):
        found = _merge_requests(worktree, branch)
        return found[0].url if found else None
    out = _gh(worktree, "pr", "list", "--head", branch, "--state", "open", "--json", "url")
    try:
        found = json.loads(out or "[]")
    except ValueError:
        raise HostError("`gh pr list` gave an answer that is not JSON") from None
    return str(found[0]["url"]) if found else None


@dataclass(frozen=True)
class PullRequest:
    url: str
    draft: bool
    state: str  # as `gh` says it: OPEN, CLOSED, MERGED (GitLab's are mapped to these)
    base: str | None = None  # the branch it goes into; None: not said
    branch: str | None = None  # the one it brings; it and `title`: only of `pull_request`
    head: str | None = None  # that one's commit, once merged the one it was merged at
    title: str = ""

    @property
    def number(self) -> int | None:
        last = self.url.rstrip("/").rpartition("/")[2]
        return int(last) if last.isascii() and last.isdigit() else None


def _merge_requests(worktree: str | Path, branch: str, *which: str) -> list[PullRequest]:
    """The branch's merge requests on GitLab, the newest first: the open ones, or those that the
    options `which` ask for."""
    args = ("mr", "list", "--source-branch", branch, "--output", "json", *which)
    try:
        return [
            PullRequest(
                str(each["web_url"]),
                bool(each.get("draft") or each.get("work_in_progress")),
                _GITLAB_STATES.get(str(each["state"]), "CLOSED"),
                each.get("target_branch"),
                head=each.get("sha"),
            )
            for each in _glab_json(worktree, *args) or []
        ]
    except KeyError, TypeError, AttributeError:
        raise HostError("`glab mr list` gave an answer that cannot be read") from None


def _pull_requests(worktree: str | Path, branch: str, *which: str) -> list[PullRequest]:
    """The branch's pull requests on GitHub that the options `which` ask for, the newest first."""
    fields = "url,isDraft,state,baseRefName,headRefOid"
    args = ("pr", "list", "--head", branch, *which, "--json", fields)
    try:
        return [
            PullRequest(
                str(each["url"]),
                bool(each["isDraft"]),
                str(each["state"]),
                each.get("baseRefName"),
                head=each.get("headRefOid"),
            )
            for each in json.loads(_gh(worktree, *args) or "[]")
        ]
    except ValueError, KeyError, TypeError, AttributeError:
        raise HostError("`gh pr list` gave an answer that cannot be read") from None


def last_pull_request(
    worktree: str | Path, branch: str, base: str | None = None
) -> PullRequest | None:
    """The branch's open pull request, else its newest one; None: it never had one. `base`: only of
    those into this branch. Raises HostError."""
    if on_gitlab(worktree):
        into = ("--target-branch", base) if base else ()
        found = _merge_requests(worktree, branch, *into, "--all")
    else:
        into = ("--base", base) if base else ()
        found = _pull_requests(worktree, branch, *into, "--state", "all")
    if base is not None:
        found = [each for each in found if each.base == base]
    return next((each for each in found if each.state == "OPEN"), found[0] if found else None)


def mark_ready(worktree: str | Path, url: str) -> None:
    """Take a pull request out of draft. Raises HostError."""
    if not on_gitlab(worktree):
        _gh(worktree, "pr", "ready", url)
        return
    number = PullRequest(url, True, "OPEN").number
    if number is None:
        raise HostError(f"`{url}` is not the address of a merge request")
    _glab(worktree, "mr", "update", str(number), "--ready")


def new_pull_request(
    worktree: str | Path, branch: str, base: str, title: str, body: str, draft: bool = False
) -> str:
    """Open a pull request of the branch into `base`: its address. Raises HostError."""
    if on_gitlab(worktree):
        args = ("mr", "create", "--source-branch", branch, "--target-branch", base)
        args += ("--title", title, "--description", body, "--yes")
        out = _glab(worktree, *args, *(("--draft",) if draft else ()))
    else:
        args = ("pr", "create", "--head", branch, "--base", base, "--title", title)
        args += ("--draft",) if draft else ()
        out = _gh(worktree, *args, "--body-file", "-", text=body)
    lines = [line.strip() for line in out.splitlines() if line.strip().startswith("http")]
    return lines[-1] if lines else out.strip()


MERGE_METHODS = ("merge", "squash", "rebase")


def pull_request(worktree: str | Path, number: int) -> PullRequest:
    """The pull request of that number. Raises HostError, also when there is none."""
    try:
        if on_gitlab(worktree):
            found = _glab_json(worktree, "mr", "view", str(number), "--output", "json")
            return PullRequest(
                str(found["web_url"]),
                bool(found.get("draft") or found.get("work_in_progress")),
                _GITLAB_STATES.get(str(found["state"]), "CLOSED"),
                str(found["target_branch"]),
                str(found["source_branch"]),
                str(found["sha"]),
                str(found["title"]),
            )
        fields = "url,isDraft,state,baseRefName,headRefName,headRefOid,title"
        found = json.loads(_gh(worktree, "pr", "view", str(number), "--json", fields))
        return PullRequest(
            str(found["url"]),
            bool(found["isDraft"]),
            str(found["state"]),
            str(found["baseRefName"]),
            str(found["headRefName"]),
            str(found["headRefOid"]),
            str(found["title"]),
        )
    except ValueError, KeyError, TypeError, AttributeError:
        raise HostError(f"the host's answer about #{number} cannot be read") from None


def merge_pull_request(worktree: str | Path, number: int, method: str, head: str) -> None:
    """Merge it by `method`, one of MERGE_METHODS, while `head` is still its last commit: the host
    refuses it otherwise, and when its own rules do. Its branch stays. Raises HostError."""
    if on_gitlab(worktree):
        how = () if method == "merge" else (f"--{method}",)
        args = ("mr", "merge", str(number), "--yes", "--auto-merge=false", "--sha", head)
        _glab(worktree, *args, *how)
    else:
        _gh(worktree, "pr", "merge", str(number), f"--{method}", "--match-head-commit", head)


def close_pull_request(worktree: str | Path, number: int) -> None:
    """Close it without merging; its branch stays. Raises HostError."""
    if on_gitlab(worktree):
        _glab(worktree, "mr", "close", str(number))
    else:
        _gh(worktree, "pr", "close", str(number))
