"""The end of a workflow with steps (docs/workflows.md#endings), carried out by cuadrilla in the
check process (core/step_check.py) once the end's rules pass. When the end starts is
core/steps.py's.

- `none` does nothing, and `report` writes the run's report (`report_text`) to the task folder.
- `pull_request` pushes the chat's branch and opens a pull request into its base branch with
  `gh` or `glab` (hosts.py), unless the chat's automation profile leaves that to the owner. It opens a
  draft: the profile may take it out of draft once the checks pass (core/git_deliver.py). It
  looks for an open one first, so an end that runs again, after a crash or a Try again, opens
  none twice. With no remote, no Git or nothing changed, it opens none and says why.
- `merge` merges the chat's branch into its base branch, only with the project's permission
  (`allow_merge`) and never into a protected branch: one the project lists
  (`protected_branches`, names or patterns), or one the host protects; a host that cannot be
  asked protects it. Both are read as the default branch has them (rules.settings), never from
  the chat's worktree. The chat's automation profile must let it merge too, into a branch it
  lists, still when the rules have passed. The base as it is now is merged into the chat's branch first, the rules
  are checked on that commit, and the base then moves on to it: pushed to the remote, or, with
  none, moved on in the repository. A base that moved meanwhile is merged and checked again, up
  to MERGE_TRIES times. A branch the base has already is not merged twice.
- `carry_out` checks first that nothing is left uncommitted (`unready`): a pull request and a
  merge take the chat's commits, so the rules are checked on what the end would deliver.
- In a folder of several repositories (repo_trees.py) both take the branch in each repository the
  chat changed, with a pull request or a merge for each. Git cannot merge several at once: every
  refusal that can be known (permission, protection, conflicts, the rules) is looked for in all of
  them before the first is merged, and an end that stops half-way says what it did. Trying again
  goes on with the rest. The folder's other files are the owner's to apply.

What fails raises EndError, and the chat waits on you with the reason. After any end the run is
done and the chat is In review.
"""

from __future__ import annotations

import contextlib
import fnmatch
import sqlite3
from collections.abc import Callable
from dataclasses import dataclass, replace
from pathlib import Path

from .. import (
    automation,
    branch_flow,
    copies,
    git,
    hosts,
    landing,
    pull_checks,
    repo_trees,
    rules,
    step_runs,
)
from ..models import Agent, Project
from ..step_runs import StepRun, WorkflowRun
from ..store import Store
from ..textfmt import fit_line
from . import steps, usage

REPORT_FILE = "report.md"
NONE, REPORT, PULL_REQUEST, MERGE = "none", "report", "pull_request", "merge"
DELIVERED = (PULL_REQUEST, MERGE)  # the ends that take the chat's commits
MERGE_TRIES = 3  # rounds of merging a base that moved while the rules were checked
TASK_LINES = 20  # of the chat's task, in the report
NOTE_CHARS = 300  # of a step's note, in the report


Check = Callable[..., str | None]  # the end's rules: why one fails


class EndError(RuntimeError):
    """The end cannot be carried out; the message says why."""


def _chat(store: Store, run: WorkflowRun) -> tuple[Agent, Project]:
    lead = store.get_agent(run.chat_id)
    project = store.get_project(lead.project) if lead and lead.project else None
    if lead is None or project is None:
        raise EndError("the chat or its project is gone")
    return lead, project


def carry_out(store: Store, run: WorkflowRun, rules_fail: Check) -> str:
    """Check the end's rules (`rules_fail`: why one fails, given the commit the base is at or
    nothing for the chat's base branch; None: none fails) on what the end would deliver, and
    carry it out: what happened, for the chat. Raises EndError."""
    if why := unready(store, run):
        raise EndError(why)
    if run.trial and run.end["action"] in DELIVERED:
        if why := rules_fail():
            raise EndError(why)
        return _held_back(store, run)
    if run.end["action"] == MERGE:
        try:
            work = _deliveries(store, run)
            said = _merge(store, run, rules_fail)
            # Not in several repositories until all of them are merged: an end that stopped
            # half-way is no merged chat yet. What fails here can't undo the merge.
            if work:
                with contextlib.suppress(sqlite3.Error):
                    usage.note_merged(store, _chat(store, run)[0])
            return said
        finally:
            _measure(store, run)
    if why := rules_fail():
        raise EndError(why)
    try:
        return deliver(store, run)
    finally:
        _measure(store, run)


@dataclass(frozen=True)
class Delivery:
    """A branch the end delivers: the chat's, in its one repository or in one of several. `repo`:
    the owner's checkout; `tree`: the worktree; `name`: the repository's, None for the only one."""

    repo: str
    tree: str
    branch: str
    base: str
    name: str | None = None

    @property
    def where(self) -> str:
        return f" in {self.name}" if self.name else ""


def _deliveries(store: Store, run: WorkflowRun) -> list[Delivery]:
    """What the end delivers: the chat's branch, or in a folder of several repositories the one
    in each repository it changed; [] when it changed nothing. Raises EndError."""
    lead, project = _chat(store, run)
    return deliveries_of(store, lead, project, steps.worktree_of(store, run, None))


def deliveries_of(
    store: Store, lead: Agent, project: Project, tree: Agent | None
) -> list[Delivery]:
    """`_deliveries`, of the chat `lead` leads; `tree`: the agent whose worktree is the chat's."""
    if tree is None or not Path(tree.cwd).is_dir():
        return []
    if project.git:
        if not tree.branch:
            return []
        own = lead.base_ref or project.base_branch
        return [_into_chosen(store, lead, Delivery(project.path, tree.cwd, tree.branch, own))]
    try:
        changed = steps.changed_trees(store, lead, tree)
    except (git.GitError, OSError) as exc:
        raise EndError(f"the chat's worktrees cannot be read: {exc}") from None
    return [
        _into_chosen(
            store,
            lead,
            Delivery(str(each.repo), str(each.path), each.branch, each.base_ref, each.name),
        )
        for each in changed
    ]


def _into_chosen(store: Store, lead: Agent, each: Delivery) -> Delivery:
    """Into the branch the owner chose for the chat's work (landing.py), where the repository has
    it. Raises EndError."""
    chosen = landing.base_of(store, lead.id)
    if chosen is None or chosen == each.branch:
        return each
    try:
        ref = landing.ref_in(each.repo, git.remote_of(each.repo), chosen)
    except git.GitError as exc:
        raise EndError(str(exc)) from None
    return replace(each, base=ref) if ref else each


def base_missing(each: Delivery, remote: str, into: str) -> bool:
    """Whether the remote lacks the branch a pull request goes into: another chat's, which work is
    stacked on, may be only here. Raises GitError."""
    if git.resolve_commit(each.repo, f"refs/remotes/{remote}/{into}", git.own_env()):
        return False
    return git.remote_tip(each.repo, remote, into, hosts.PUSH_SECONDS) is None


def must_have_base(each: Delivery, remote: str, into: str) -> None:
    """Raise EndError when it does: cuadrilla by itself pushes no other chat's branch."""
    if base_missing(each, remote, into):
        raise EndError(
            f"`{into}`{each.where} is not on {remote} yet, so no pull request into it: open it"
            " yourself, which pushes that branch first"
        )


def _measure(store: Store, run: WorkflowRun) -> None:
    """Have the chat list say what the chat's repositories hold after the end."""
    lead, _ = _chat(store, run)
    repo_trees.measure(store, repo_trees.read(store, lead))


def _has_repos(store: Store, run: WorkflowRun) -> bool:
    """Whether the chat's work is in Git: its folder is a repository, or it has worktrees of
    those in it."""
    lead, project = _chat(store, run)
    return project.git or bool(repo_trees.read(store, lead))


def unready(store: Store, run: WorkflowRun) -> str | None:
    """Why the end's rules cannot be checked on what it would deliver yet; None: they can."""
    if run.end["action"] not in DELIVERED:
        return None
    for each in _deliveries(store, run):
        try:
            left = git.status_paths(each.tree, git.view_env(each.tree))
        except (git.GitError, OSError) as exc:
            return f"the chat's worktree{each.where} cannot be read: {exc}"
        if left:
            files = "1 file is" if len(left) == 1 else f"{len(left)} files are"
            return (
                f"{files} not committed in the chat's worktree{each.where}: commit or discard them"
            )
    return None


def deliver(store: Store, run: WorkflowRun) -> str:
    """Carry out the end's action: what happened, for the chat. Raises EndError."""
    action = run.end["action"]
    lead, project = _chat(store, run)
    if action == REPORT:
        path = steps.task_folder(store, lead) / REPORT_FILE
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(report_text(store, run), encoding="utf-8")
        except OSError as exc:
            raise EndError(f"the report could not be written to {path}: {exc}") from None
        return f"The workflow `{run.workflow}` is done: its report is in `{path}`."
    if action == PULL_REQUEST:
        return _pull_request(store, run, lead, project)
    if action == NONE:
        return f"The workflow `{run.workflow}` is done."
    raise EndError(f"the end `{action}` is not known")


def _named(store: Store, run: WorkflowRun) -> list[Delivery]:
    """`_deliveries`, for a text: none when they cannot be read."""
    try:
        return _deliveries(store, run)
    except EndError:
        return []


def _held_back(store: Store, run: WorkflowRun) -> str:
    """What a trial's end would have delivered, which it does not: nothing is merged, pushed
    or opened, so the try stays on this machine until its chat is deleted."""
    lead, project = _chat(store, run)
    merges = run.end["action"] == MERGE
    parts = [
        f"merged `{each.branch}` into `{each.base}`{each.where}"
        if merges
        else f"opened a pull request of `{each.branch}` into `{each.base}`{each.where}"
        for each in _named(store, run)
    ]
    if not parts:
        into = lead.base_ref or project.base_branch or "the base branch"
        parts = [
            f"merged the chat's branch into `{into}`"
            if merges
            else f"opened a pull request of the chat's branch into `{into}`"
        ]
    return (
        f"The trial of the workflow `{run.workflow}` is done: its rules pass, and a run that is"
        f" not a trial would have {' and '.join(parts)}. Nothing was merged, pushed or opened;"
        " delete the chat to remove its worktree and branch."
    )


NOTES = (".md", ".markdown", ".mdx", ".txt", ".rst")  # what the app calls so too (changes.ts)
OTHERS_NAMED = 3


def _others(store: Store, run: WorkflowRun) -> str:
    """In a folder of several repositories, that the changes to its other files are left to the
    owner; "" when there are none."""
    lead, project = _chat(store, run)
    if project.git or not lead.owns_copy:
        return ""
    try:
        paths = copies.changed_files(copies.of(project.name, lead.id, lead.cwd))
    except copies.CopyError, git.GitError, OSError:
        return ""
    if not paths:
        return ""
    kind = "note" if all(path.lower().endswith(NOTES) for path in paths) else "file"
    count = f"{len(paths)} {kind}{'' if len(paths) == 1 else 's'}"
    names = ", ".join(f"`{path}`" for path in paths[:OTHERS_NAMED])
    more = len(paths) - OTHERS_NAMED
    rest = f" and {more} more" if more > 0 else ""
    return f" {count} in the folder, outside any repo, for you to apply: {names}{rest}."


def _pull_request(store: Store, run: WorkflowRun, lead: Agent, project: Project) -> str:
    done = f"The workflow `{run.workflow}` is done"
    if not _has_repos(store, run):
        return (
            f"{done}. This folder is not a Git repository, so no pull request:"
            " review the chat's changes."
        )
    deliveries = _deliveries(store, run)
    if not deliveries:
        return (
            f"{done}. The chat changed nothing, so there is no pull request to open."
            if project.git
            else f"{done}. The chat changed no repository, so there is no pull request to open."
            f"{_others(store, run)}"
        )
    profile = automation.resolve(store, project.name, lead.id)
    if profile.value(automation.LAND) == landing.MERGE:
        names = " and ".join(f"`{each.branch}`{each.where}" for each in deliveries)
        return f"{done}. Your profile lands work without a pull request: land {names}." + _others(
            store, run
        )
    dial = profile.value(automation.PULL_REQUEST)
    ready, said = openable(deliveries)
    if dial == "you" and ready:
        names = " and ".join(f"`{each.branch}`{each.where}" for each, _ in ready)
        first = f"{done}. The pull request of {names} is yours to open."
        return " ".join([first, *said]) + _others(store, run)
    opened: list[str] = []
    for each, remote in ready:
        into = each.base.removeprefix(f"{remote}/")
        try:
            hosts.push(each.tree, remote, each.branch)
            found = hosts.open_pull_request(each.tree, each.branch)
            if found:
                opened.append(
                    f"`{each.branch}`{each.where} is pushed to its open pull request {found}"
                )
                continue
            title = title_of(lead, run.task)
            body = report_text(store, run)
            must_have_base(each, remote, into)
            url = hosts.new_pull_request(each.tree, each.branch, into, title, body, draft=True)
        except (hosts.HostError, git.GitError, EndError) as exc:
            raise EndError(
                _so_far(f"{exc}{f' ({each.name})' if each.name else ''}", opened)
            ) from None
        pull_checks.opened(store, each.branch)
        opened.append(
            f"it opened the draft pull request {url} of `{each.branch}` into `{into}`{each.where}"
        )
    first = f"{done}: {'; '.join(opened)}." if opened else f"{done}."
    return " ".join([first, *said]) + _others(store, run)


def title_of(lead: Agent, task: str) -> str:
    """A pull request's title."""
    return fit_line(lead.title or lead.name or task, 120)


def openable(deliveries: list[Delivery]) -> tuple[list[tuple[Delivery, str]], list[str]]:
    """Those a pull request can be opened for, each with its remote, and why for each other one.
    Raises EndError."""
    said: list[str] = []
    ready: list[tuple[Delivery, str]] = []
    for each in deliveries:
        try:
            remote = git.remote_of(each.repo)
            ahead = git.git(
                each.tree, "rev-list", "--count", f"{each.base}..HEAD", timeout=git.CHECK_TIMEOUT
            )
        except git.GitError as exc:
            raise EndError(str(exc)) from None
        if ahead == "0":
            said.append(
                f"The chat's branch{each.where} has no commit of its own, so no pull request."
            )
        elif remote is None:
            place = f"The repository {each.name}" if each.name else "This repository"
            said.append(
                f"{place} has no remote, so no pull request: the chat's branch"
                f" `{each.branch}` is yours to review and merge."
            )
        elif git.is_commit(each.base):
            said.append(
                f"{each.name} had no branch checked out when the chat started, so no pull request:"
                f" its branch `{each.branch}` is yours to review and merge."
            )
        else:
            ready.append((each, remote))
    return ready, said


def _so_far(why: str, done: list[str]) -> str:
    """Why the end stopped, with what it did before in other repositories."""
    return f"{why}. Done before that: {'; '.join(done)}" if done else why


def _merge(store: Store, run: WorkflowRun, rules_fail: Check) -> str:
    done = f"The workflow `{run.workflow}` is done"
    lead, project = _chat(store, run)
    deliveries = _deliveries(store, run)
    if not _has_repos(store, run):
        if why := rules_fail():
            raise EndError(why)
        return (
            f"{done}. This folder is not a Git repository, so nothing is merged:"
            " review the chat's changes."
        )
    if not deliveries:
        nothing = "nothing" if project.git else "no repository"
        return (
            f"{done}. The chat changed {nothing}, so there is nothing to merge."
            f"{_others(store, run)}"
        )
    merged = merge_all(store, lead, deliveries, rules_fail)
    return f"{done}: {'; '.join(merged)}.{_others(store, run)}"


def merge_all(
    store: Store, lead: Agent, deliveries: list[Delivery], rules_fail: Check
) -> list[str]:
    """Merge each into its base branch (module doc), once `rules_fail` finds nothing wrong with
    the commits that would become the bases: what happened to each. Raises EndError."""
    # Everything that can refuse is asked in every repository before the first one is merged.
    profile = automation.resolve(store, lead.project, lead.id)
    project = store.get_project(lead.project or "")
    flows = {each.name: each for each in branch_flow.flows(store, project)} if project else {}
    targets = []
    for each in deliveries:
        remote, into = _may_merge(each, profile)
        flow = flows.get(each.name or "")
        if flow and into in branch_flow.protected(flow):
            raise EndError(
                f"`{into}`{each.where} is the release branch, which nothing is merged into by"
                " itself: merge it yourself, or change it under Branch flow in Settings"
            )
        targets.append((each, remote, into))
    merged: list[str] = []
    left = targets
    for _ in range(MERGE_TRIES):
        tips: dict[str, str] = {}
        heads: dict[str, str] = {}  # what the rules are checked on, and so what is merged
        pending = []
        for each, remote, into in left:
            try:
                tip = _tip(each.repo, remote, into)
                if git.is_ancestor(each.tree, "HEAD", tip):
                    merged.append(
                        f"`{into}`{each.where} has the chat's branch `{each.branch}` already"
                    )
                    continue
                if not git.is_ancestor(each.tree, tip, "HEAD"):
                    message = f"Merge {into} into {each.branch}"
                    if conflicts := git.merge_commit(each.tree, tip, message):
                        raise EndError(
                            _so_far(
                                f"`{into}`{each.where} moved on and conflicts with the chat's"
                                f" branch in {', '.join(conflicts[:5])}: merge `{into}` into"
                                f" `{each.branch}` by hand in {each.tree}, then try again",
                                merged,
                            )
                        )
                heads[each.name or ""] = git.git(
                    each.tree, "rev-parse", "HEAD", timeout=git.CHECK_TIMEOUT
                )
            except git.GitError as exc:
                raise EndError(_so_far(_not_merged(each, into, exc), merged)) from None
            tips[each.name or ""] = tip
            pending.append((each, remote, into))
        if not pending:
            return merged
        if why := rules_fail(tips if pending[0][0].name else tips[""]):
            raise EndError(_so_far(why, merged))
        # The rules may take long: the owner may have taken the permission back meanwhile.
        profile = automation.resolve(store, lead.project, lead.id)
        for each, _, into in pending:
            if why := _not_listed(each, into, profile):
                raise EndError(_so_far(why, merged))
        left = []
        for each, remote, into in pending:
            tip, head = tips[each.name or ""], heads[each.name or ""]
            try:
                if remote:
                    moved = git.push_commit(each.tree, remote, head, into, hosts.PUSH_SECONDS)
                else:
                    moved = git.move_branch(each.repo, into, tip, head)
            except git.GitError as exc:
                raise EndError(_so_far(_not_merged(each, into, exc), merged)) from None
            if moved:
                merged.append(f"it merged `{each.branch}` into `{into}`{each.where} ({head[:12]})")
            else:
                left.append((each, remote, into))
        if not left:
            return merged
    names = ", ".join(f"`{into}`{each.where}" for each, _, into in left)
    raise EndError(
        _so_far(f"{names} kept moving while the rules were checked: try the end again", merged)
    )


def _not_merged(each: Delivery, into: str, exc: Exception) -> str:
    return f"`{each.branch}` could not be merged into `{into}`{each.where}: {exc}"


def _may_merge(each: Delivery, profile: automation.Profile) -> tuple[str | None, str]:
    """The remote and the branch the end merges into, once the repository lets it, its
    `allow_merge` and no protected branch, its own or the host's, and the chat's profile does, with
    the branch on its list. Raises EndError."""
    branch = each.branch
    try:
        settings, where = rules.settings(each.repo)
        remote = git.remote_of(each.repo)
    except (rules.RuleError, git.GitError) as exc:
        raise EndError(f"whether it may merge{each.where} cannot be read: {exc}") from None
    into = each.base.removeprefix(f"{remote}/") if remote else each.base
    who = each.name or "this project"
    if git.is_commit(into):
        raise EndError(
            f"{who} had no branch checked out when the chat started: merge `{branch}` yourself"
        )
    if not settings.allow_merge:
        raise EndError(
            f"{who} does not let a workflow merge without you (`allow_merge` in {where}):"
            f" merge `{branch}` into `{into}` yourself, or turn it on there"
        )
    if any(fnmatch.fnmatchcase(into, pattern) for pattern in settings.protected_branches):
        raise EndError(
            f"`{into}` is a protected branch of {each.name or 'the project'}"
            f" (`protected_branches` in {where}): merge it yourself"
        )
    if why := _not_listed(each, into, profile):
        raise EndError(why)
    if remote:
        try:
            on_host = hosts.protected(each.tree, into)
        except hosts.HostError as exc:
            raise EndError(
                f"the host cannot say whether `{into}`{each.where} is protected ({exc}), so it"
                " counts as protected: merge it yourself"
            ) from None
        if on_host:
            raise EndError(
                f"`{into}`{each.where} is a protected branch on the host: merge it yourself"
            )
    return remote, into


def _not_listed(each: Delivery, into: str, profile: automation.Profile) -> str | None:
    """Why the chat's profile does not let cuadrilla merge into the branch; None: it does."""
    if profile.value(automation.MERGE) != "listed":
        return (
            f"the automation profile never merges by itself: merge `{each.branch}` into `{into}`"
            f"{each.where} yourself, or change its Merge setting"
        )
    if into not in profile.merge_branches["value"]:
        return (
            f"`{into}`{each.where} is not one of the branches your automation profile may merge"
            f" into: merge `{each.branch}` yourself, or add `{into}` to them"
        )
    return None


def _tip(repo: str, remote: str | None, into: str) -> str:
    """The base branch's commit as it is now: the remote's, fetched, else the repository's.
    Raises GitError."""
    if remote:
        git.git(repo, "fetch", "--quiet", remote, f"refs/heads/{into}", timeout=hosts.PUSH_SECONDS)
        return git.git(repo, "rev-parse", "FETCH_HEAD^{commit}", timeout=git.CHECK_TIMEOUT)
    return git.git(repo, "rev-parse", f"refs/heads/{into}^{{commit}}", timeout=git.CHECK_TIMEOUT)


def report_text(store: Store, run: WorkflowRun) -> str:
    """The run's report: the task, each step that ran and what it came to, the end's rules and
    the changes. A pull request's description too."""
    lead, project = _chat(store, run)
    task = run.task.strip().splitlines()[:TASK_LINES]
    lines = [
        f"# {lead.title or lead.name}",
        "",
        f"The workflow `{run.workflow}` ran the chat's task:",
        "",
        *[f"> {line}".rstrip() for line in task],
        "",
        "## Steps",
        "",
    ]
    rows = step_runs.steps_of(store, run.id)
    lines += [_step_line(run, row) for row in rows if row.block is None and not run.is_end(row)]
    when = run.end.get("when")
    if when:
        shown = ", ".join(f"`{_rule_name(c)}`" for c in rules.all_of(when))
        lines += ["", "## The end", "", f"Its conditions held: {shown}."]
    changes = _changes(store, run, lead, project)
    if changes:
        lines += ["", "## Changes", "", changes]
    return "\n".join(lines) + "\n"


def _step_line(run: WorkflowRun, row: StepRun) -> str:
    definition = run.definition_of(row)
    parts = []
    if "gate" in definition and row.outcome == step_runs.APPROVED and row.note:
        parts.append(row.note)  # overnight.GATE_NOTE
    elif "gate" in definition:
        parts.append({"approved": "approved", "sent_back": "sent back"}.get(row.outcome or "", ""))
    if row.result:
        parts.append(f"result `{row.result}`")
    if output := definition.get("output"):
        parts.append(f"handed over `{output}`")
    if "loop" in definition and row.outcome:
        parts.append(f"its loop's check {row.outcome}")
    if row.status != step_runs.DONE:
        parts.append(row.status)
    if row.note and row.outcome == step_runs.FAILED:
        parts.append(fit_line(row.note, NOTE_CHARS))
    shown = "; ".join(part for part in parts if part) or "done"
    return f"- `{row.step}`: {shown}."


def _rule_name(condition: object) -> str:
    rule = rules.kind(condition)
    if rule is None and isinstance(condition, dict):
        return f"{condition['step']} gave {condition['result']}"
    if isinstance(condition, dict):
        return f"{rule}: {condition[rule]}"
    return str(rule)


def _changes(store: Store, run: WorkflowRun, lead: Agent, project: Project) -> str | None:
    tree = steps.worktree_of(store, run, None)
    if not _has_repos(store, run) or tree is None or not Path(tree.cwd).is_dir():
        return None
    try:
        if project.git:
            base = lead.base_ref or project.base_branch
            return _counted(rules.diff(tree.cwd, base).files, f"`{base}`")
        found = steps.workspace_diff(store, lead, tree, project)
    except rules.RuleError:
        return None
    return "\n".join(
        f"- {f'`{name}`' if name else 'Other files'}:"
        f" {_counted(part.files, f'`{part.branch}`' if name else 'the folder')}"
        for name, part in found.parts.items()
        if part.files
    )


def _counted(files: list[rules.File], base: str) -> str:
    added = sum(each.added for each in files)
    removed = sum(each.removed for each in files)
    shown = "1 file" if len(files) == 1 else f"{len(files)} files"
    return f"{shown} changed against {base}, {added} lines added and {removed} removed."
