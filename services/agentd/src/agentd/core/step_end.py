"""The end of a workflow with steps (docs/workflows.md#endings), carried out by cuadrilla in the
check process (core/step_check.py) once the end's rules pass. When the end starts is
core/steps.py's.

- `none` does nothing, and `report` writes the run's report (`report_text`) to the task folder.
- `pull_request` pushes the chat's branch and opens a pull request into its base branch with
  `gh` (hosts.py). It looks for an open one first, so an end that runs again, after a crash or a
  Try again, opens none twice. With no remote, no Git or nothing changed, it opens none and says
  why.
- `unready` comes before the rules: a pull request takes the chat's commits, so the rules are
  checked on what it would deliver only once nothing is left uncommitted.

What fails raises EndError, and the chat waits on you with the reason. After any end the run is
done and the chat is In review.
"""

from __future__ import annotations

from pathlib import Path

from .. import git, hosts, rules, step_runs
from ..models import Agent, Project
from ..step_runs import StepRun, WorkflowRun
from ..store import Store
from ..textfmt import fit_line
from . import steps

REPORT_FILE = "report.md"
NONE, REPORT, PULL_REQUEST = "none", "report", "pull_request"
TASK_LINES = 20  # of the chat's task, in the report
NOTE_CHARS = 300  # of a step's note, in the report


class EndError(RuntimeError):
    """The end cannot be carried out; the message says why."""


def _chat(store: Store, run: WorkflowRun) -> tuple[Agent, Project]:
    lead = store.get_agent(run.chat_id)
    project = store.get_project(lead.project) if lead and lead.project else None
    if lead is None or project is None:
        raise EndError("the chat or its project is gone")
    return lead, project


def unready(store: Store, run: WorkflowRun) -> str | None:
    """Why the end's rules cannot be checked on what it would deliver yet; None: they can."""
    if run.end["action"] != PULL_REQUEST:
        return None
    lead, project = _chat(store, run)
    tree = steps.worktree_of(store, run, None)
    if not project.git or tree is None or not Path(tree.cwd).is_dir():
        return None
    try:
        left = git.status_paths(tree.cwd, git.view_env(tree.cwd))
    except (git.GitError, OSError) as exc:
        return f"the chat's worktree cannot be read: {exc}"
    if left:
        files = "1 file is" if len(left) == 1 else f"{len(left)} files are"
        return f"{files} not committed in the chat's worktree: commit or discard them"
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


def _pull_request(store: Store, run: WorkflowRun, lead: Agent, project: Project) -> str:
    done = f"The workflow `{run.workflow}` is done"
    tree = steps.worktree_of(store, run, None)
    if not project.git:
        return f"{done}. This folder has no Git, so no pull request: review the chat's changes."
    if tree is None or not tree.branch or not Path(tree.cwd).is_dir():
        return f"{done}. The chat changed nothing, so there is no pull request to open."
    branch, base = tree.branch, lead.base_ref or project.base_branch
    try:
        ahead = git.git(tree.cwd, "rev-list", "--count", f"{base}..HEAD", timeout=git.CHECK_TIMEOUT)
        remote = git.remote_of(project.path)
    except git.GitError as exc:
        raise EndError(str(exc)) from None
    if ahead == "0":
        return f"{done}. The chat's branch has no commit of its own, so no pull request."
    if remote is None:
        return (
            f"{done}. This repository has no remote, so no pull request: the chat's branch"
            f" `{branch}` is yours to review and merge."
        )
    into = base.removeprefix(f"{remote}/")
    try:
        hosts.push(tree.cwd, remote, branch)
        found = hosts.open_pull_request(tree.cwd, branch)
        if found:
            return f"{done}: `{branch}` is pushed to its open pull request {found}."
        title = fit_line(lead.title or lead.name or run.task, 120)
        url = hosts.new_pull_request(tree.cwd, branch, into, title, report_text(store, run))
    except hosts.HostError as exc:
        raise EndError(str(exc)) from None
    return f"{done}: it opened the pull request {url} of `{branch}` into `{into}`."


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
    if "gate" in definition:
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
    if not project.git or tree is None or not Path(tree.cwd).is_dir():
        return None
    base = lead.base_ref or project.base_branch
    try:
        found = rules.diff(tree.cwd, base)
    except rules.RuleError:
        return None
    added = sum(each.added for each in found.files)
    removed = sum(each.removed for each in found.files)
    files = "1 file" if len(found.files) == 1 else f"{len(found.files)} files"
    return f"{files} changed against `{base}`, {added} lines added and {removed} removed."
