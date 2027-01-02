"""The repository's host, for the ending of a workflow that opens a pull request
(core/step_end.py), the Git steps of an automation profile (core/git_deliver.py), Open PR
(core/open_pr.py), New pull request (core/new_pull.py) and the watch of the pull requests' checks
(core/pull_watch.py): push a branch to the remote, find or open its pull request, and read its
checks and the log of a failed one, with the host's CLI, signed in as you: the GitHub CLI (`gh`), or the GitLab
CLI (`glab`) when the remote is on GitLab (a merge request there). Nothing here holds a token: git,
`gh` and `glab` use your own sign-ins, as the desktop app's pull requests do.

Every failure raises HostError with git's or the CLI's reason, RateLimited when the host's rate
limit is the reason.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlsplit

from . import git
from .redact import redact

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


# How `gh` and `glab` say that the rate limit is reached. A branch's name has no space, so none
# named in another failure reads as this.
_RATE_LIMITED = re.compile(r"(API|secondary) rate limit|HTTP 429|429 Too Many", re.IGNORECASE)


class HostError(RuntimeError):
    """The host could not be reached or refused; the message says why."""


class RateLimited(HostError):
    """The host refuses until its rate limit starts again."""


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
            encoding="utf-8",
            errors="replace",  # a log holds what a program printed
            timeout=GH_SECONDS,
            check=False,
        )
    except subprocess.TimeoutExpired:
        raise HostError(f"{said} gave no answer in {GH_SECONDS:g} s") from None
    except OSError as exc:
        raise HostError(f"`{name}` could not run: {exc}") from None
    if done.returncode != 0:
        reason = (done.stderr or done.stdout).strip().splitlines()
        limited = any(_RATE_LIMITED.search(line) for line in done.stderr.splitlines())
        kind = RateLimited if limited else HostError
        raise kind(f"{said} failed: {reason[-1] if reason else 'no reason'}")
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


# -- checks -------------------------------------------------------------------------------------

QUEUED, RUNNING, PASSED, FAILED, SKIPPED = "queued", "running", "passed", "failed", "skipped"
CHECK_PAGES = 10  # of 100 checks each, at most
LOG_CHARS = 20_000  # of the end of a log
_LOG_READ = 2_000_000  # of its end, which is redacted before it is cut to LOG_CHARS

# A GitHub check run's conclusion. One that isn't here failed: nobody can say that it passed.
_CONCLUSIONS = {"SUCCESS": PASSED, "SKIPPED": SKIPPED, "NEUTRAL": SKIPPED}
_STATUSES = {"SUCCESS": PASSED, "PENDING": RUNNING, "EXPECTED": QUEUED}  # a commit status's state
_JOBS = {"running": RUNNING, "canceling": RUNNING, "success": PASSED, "skipped": SKIPPED}
_JOBS |= {"failed": FAILED, "canceled": FAILED}  # a GitLab job's status; any other one waits
_CHECKS_QUERY = """\
query($owner: String!, $name: String!, $number: Int!, $after: String) {
  rateLimit { limit remaining resetAt }
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    state isDraft headRefOid
    commits(last: 1) { nodes { commit { oid statusCheckRollup {
      contexts(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          __typename
          ... on CheckRun {
            databaseId name status conclusion detailsUrl startedAt
            isRequired(pullRequestNumber: $number)
            checkSuite { workflowRun { event workflow { name } } }
          }
          ... on StatusContext {
            context state targetUrl isRequired(pullRequestNumber: $number)
          }
        }
      }
    } } } }
  } }
}"""
_ANSI = re.compile(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])")
_SECTION = re.compile(r"section_(?:start|end):\d+:[^\r\n]*[\r\n]?")  # GitLab's folds
_STAMP = re.compile(r"^\ufeff?\d{4}-\d\d-\d\dT[\d:.]+Z ?", re.MULTILINE)  # GitHub's, on every line


@dataclass(frozen=True)
class Check:
    """One check of a commit: a GitHub check run or commit status, or a GitLab job. `state`:
    QUEUED, RUNNING, PASSED, FAILED or SKIPPED (also one that says nothing either way, as a job
    that may fail); `required`: whether the host merges only once it passed, None: not known."""

    id: str  # `run:<id>`, `job:<id>`, `pipeline:<id>` or `status:<name>`
    name: str
    state: str
    link: str | None
    required: bool | None


@dataclass(frozen=True)
class Rate:
    """What is left of the host's rate limit, as a part of it, and when it starts again."""

    left: float
    resets_at: float  # seconds since the epoch


@dataclass(frozen=True)
class PullChecks:
    """A pull request as it is now, with the checks of its head commit; [] when that has none."""

    state: str  # as PullRequest's
    draft: bool
    head: str
    checks: list[Check]
    rate: Rate | None  # None: the host doesn't say


def host_of(worktree: str | Path) -> str:
    """The host in the remote's address, to tell one host's rate limit from another's; "" when it
    can't be read."""
    try:
        remote = git.remote_of(worktree)
        url = git.git(worktree, "remote", "get-url", remote or "", timeout=git.CHECK_TIMEOUT)
    except git.GitError:
        return ""
    found = _HOST.match(url.strip())
    return found.group(1).lower() if found else ""


def _github_pull(url: str) -> tuple[str, str, str, int]:
    """(host, owner, repository, number) of a pull request's address. Raises HostError."""
    parts = urlsplit(url)
    path = parts.path.strip("/").split("/")
    if not parts.netloc or len(path) != 4 or path[2] != "pull" or not path[3].isdecimal():
        raise HostError(f"`{url}` is not the address of a pull request")
    return parts.netloc, path[0], path[1], int(path[3])


def _gitlab_number(url: str) -> int:
    number = PullRequest(url, False, "OPEN").number
    if number is None:
        raise HostError(f"`{url}` is not the address of a merge request")
    return number


def pull_checks(worktree: str | Path, url: str) -> PullChecks:
    """How the pull request at `url` and the checks of its head commit stand. Raises HostError."""
    try:
        if on_gitlab(worktree):
            return _gitlab_checks(worktree, _gitlab_number(url))
        return _github_checks(worktree, url)
    except KeyError, TypeError, AttributeError, ValueError, IndexError:
        raise HostError(f"the host's answer about the checks of {url} cannot be read") from None


def _github_checks(worktree: str | Path, url: str) -> PullChecks:
    host, owner, name, number = _github_pull(url)
    ask = ("api", "graphql", "--hostname", host, "-f", f"query={_CHECKS_QUERY}")
    ask += ("-f", f"owner={owner}", "-f", f"name={name}", "-F", f"number={number}")
    found: list[dict[str, Any]] = []
    after: tuple[str, ...] = ()
    for _ in range(CHECK_PAGES):
        data = json.loads(_gh(worktree, *ask, *after))["data"]
        pull = data["repository"]["pullRequest"]
        commits = [each["commit"] for each in pull["commits"]["nodes"]]
        # Just after a push the host may still list the commit before: those checks aren't its.
        rollup = next(
            (c["statusCheckRollup"] for c in commits if c["oid"] == pull["headRefOid"]), None
        )
        if rollup is None:
            break
        found += rollup["contexts"]["nodes"]
        page = rollup["contexts"]["pageInfo"]
        if not page["hasNextPage"]:
            break
        after = ("-f", f"after={page['endCursor']}")
    rate = data.get("rateLimit")
    return PullChecks(
        str(pull["state"]),
        bool(pull["isDraft"]),
        str(pull["headRefOid"]),
        [_github_check(each) for each in _newest(found)],
        Rate(
            rate["remaining"] / max(rate["limit"], 1),
            datetime.fromisoformat(rate["resetAt"]).timestamp(),
        )
        if rate
        else None,
    )


def _newest(found: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Without the runs of a check that a later one of the same workflow and event took the place
    of: GitHub lists both for one commit, and counts the later."""
    last: dict[tuple[Any, ...], dict[str, Any]] = {}
    for each in found:
        if each["__typename"] != "CheckRun":
            last["status", each["context"]] = each
            continue
        run = (each.get("checkSuite") or {}).get("workflowRun")
        # Without a workflow it is an app's, which may have several of a name: all count.
        key = (
            (run["workflow"]["name"], run["event"], each["name"]) if run else (each["databaseId"],)
        )
        kept = last.get(key)
        # One that hasn't started yet is the latest there is.
        if kept is None or (each["startedAt"] or "~") >= (kept["startedAt"] or "~"):
            last[key] = each
    return list(last.values())


def _github_check(raw: dict[str, Any]) -> Check:
    if raw["__typename"] != "CheckRun":
        state = _STATUSES.get(raw["state"], FAILED)
        ident, name, link = f"status:{raw['context']}", raw["context"], raw.get("targetUrl")
    else:
        if raw["status"] == "COMPLETED":
            state = _CONCLUSIONS.get(raw["conclusion"], FAILED)
        else:
            state = RUNNING if raw["status"] == "IN_PROGRESS" else QUEUED
        ident, name, link = f"run:{raw['databaseId']}", raw["name"], raw.get("detailsUrl")
    required = raw.get("isRequired")
    return Check(redact(ident), redact(name), state, redact(link) if link else None, required)


def _gitlab_checks(worktree: str | Path, number: int) -> PullChecks:
    found: Any = _glab_json(worktree, "api", f"projects/:id/merge_requests/{number}")
    head = str(found["sha"])
    state = _GITLAB_STATES.get(str(found["state"]), "CLOSED")
    checks: list[Check] = []
    if pipeline := _pipeline(worktree, number, head):
        project: Any = _glab_json(worktree, "api", "projects/:id")
        needed = project.get("only_allow_merge_if_pipeline_succeeds")
        jobs: list[dict[str, Any]] = []
        for page in range(1, CHECK_PAGES + 1):
            path = f"projects/:id/pipelines/{pipeline['id']}/jobs?per_page=100&page={page}"
            more: Any = _glab_json(worktree, "api", path)
            jobs += more
            if len(more) < 100:
                break
        checks = [_gitlab_check(each, needed) for each in jobs]
        checks += _rest_of(pipeline, checks, needed)
    draft = bool(found.get("draft") or found.get("work_in_progress"))
    return PullChecks(state, draft, head, checks, None)


def _pipeline(worktree: str | Path, number: int, head: str) -> dict[str, Any] | None:
    """The head commit's latest pipeline, or else the merge request's latest one when that ran on
    the head merged into its base, a commit of GitLab's own."""
    path = f"projects/:id/pipelines?sha={head}&order_by=id&sort=desc&per_page=1"
    found: Any = _glab_json(worktree, "api", path)
    if found:
        return found[0]
    path = f"projects/:id/merge_requests/{number}/pipelines?per_page=1"
    last: Any = _glab_json(worktree, "api", path)
    if not last:
        return None
    # Just after a push it is still the one of the commit before.
    made: Any = _glab_json(worktree, "api", f"projects/:id/repository/commits/{last[0]['sha']}")
    return last[0] if head in made["parent_ids"] else None


def _gitlab_check(raw: dict[str, Any], needed: bool | None) -> Check:
    may_fail = bool(raw.get("allow_failure"))
    state = _JOBS.get(raw["status"], QUEUED)
    # A job that may fail, or that nobody has to start, holds nothing up.
    if may_fail and (state == FAILED or raw["status"] == "manual"):
        state = SKIPPED
    link = redact(raw.get("web_url"))
    required = None if needed is None else needed and not may_fail
    return Check(f"job:{raw['id']}", redact(raw["name"]), state, link, required)


def _rest_of(pipeline: dict[str, Any], jobs: list[Check], needed: bool | None) -> list[Check]:
    """The pipeline itself as a check, when it failed or runs and none of its jobs says so: a
    pipeline that it started is not among them, nor is what is wrong with its file."""
    state = _JOBS.get(pipeline["status"], QUEUED)
    said = {each.state for each in jobs}
    if (state == FAILED and FAILED not in said) or (
        state in (QUEUED, RUNNING) and not said & {QUEUED, RUNNING}
    ):
        link = redact(pipeline.get("web_url"))
        return [Check(f"pipeline:{pipeline['id']}", "Pipeline", state, link, needed)]
    return []


def rate_resets_at(worktree: str | Path, url: str) -> float | None:
    """When GitHub's rate limit for the checks starts again, in seconds since the epoch, asked
    once it refused (this question is free). None: not known, or it isn't used up, as when it
    refuses calls that come too fast."""
    try:
        if on_gitlab(worktree):
            return None
        ask = ("api", "rate_limit", "--hostname", urlsplit(url).netloc)
        found = json.loads(_gh(worktree, *ask))["resources"]["graphql"]
        return float(found["reset"]) if found["remaining"] == 0 else None
    except HostError, KeyError, TypeError, ValueError:
        return None


def check_log(worktree: str | Path, url: str, check_id: str) -> str:
    """The end of a check's log, `check_id` as in Check, of the pull request at `url`: at most
    LOG_CHARS and redacted. It is text of the host's: whoever gives it to an agent says so
    (textfmt.as_untrusted). Raises HostError, also for a check that has none there."""
    kind, _, ident = check_id.partition(":")
    gitlab = on_gitlab(worktree)
    if kind != ("job" if gitlab else "run") or not (ident.isascii() and ident.isdecimal()):
        raise HostError("the host has no log of this check: open its link instead")
    if gitlab:
        return log_end(_glab(worktree, "api", f"projects/:id/jobs/{ident}/trace"))
    host, owner, name, _ = _github_pull(url)
    path = f"repos/{owner}/{name}/actions/jobs/{ident}/logs"
    return log_end(_gh(worktree, "api", path, "--hostname", host))


def log_end(log: str) -> str:
    """The end of a log, redacted, without colours, GitLab's folds and GitHub's times: those could
    part a token, or the lines of a key."""
    if len(log) > _LOG_READ:  # from a whole line: half a token would not be known as one
        log = log[-_LOG_READ:].partition("\n")[2]
    text = _SECTION.sub("", _ANSI.sub("", log))
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = redact(_STAMP.sub("", text)).strip()
    if len(text) <= LOG_CHARS:
        return text
    note = "[The start of the log is cut.]\n"
    cut = text[-(LOG_CHARS - len(note)) :]
    return note + cut[cut.find("\n") + 1 :]  # from a whole line
