"""Workflow files: per task, the steps and the end, or the one team of a file without steps; the
roles and their models, the team, the message bus policy, the gates, the review and the finish
(docs/workflows.md).

Lookup order, first hit wins:
  <project>/.agents/workflows/<name>.yaml  ->  ~/.agents/workflows/<name>.yaml
  (config.agents_home)  ->  packaged defaults
`.yml` is read too. A lead with no workflow of its own takes its task's, then the repo's default
(`workflow:` in <project>/.agents/config.yaml, repo_default), then the built-in `default`.
The JSON Schema is schemas/workflow.schema.json; a few mistakes are caught before it, with
messages of their own: an unknown model, a lead weaker than its workers, the message bus turned
off and a team of zero. Steps are checked across each other after it: unique ids, loops that go
back, branches that go forward, and conditions on results their step declares.
`.agents/config.yaml` also names the project's base branch and checks (repo_settings).
"""

from __future__ import annotations

import json
import os
import re
import tempfile
from dataclasses import dataclass, field
from functools import cache
from importlib import resources
from pathlib import Path
from typing import Any

import jsonschema
import yaml

from . import config

SUFFIXES = (".yaml", ".yml")
NAME = re.compile(r"^[a-z0-9][a-z0-9-]*\Z")
LEAD = "lead"
# Claude models from weakest to strongest; `opusplan` plans with Opus (Sonnet afterwards).
RANKS = {"haiku": 1, "sonnet": 2, "opus": 3, "opusplan": 3, "fable": 4}
FULL_ID = re.compile(r"^claude-(fable|opus|sonnet|haiku)(-[a-z0-9.]+)+$")
EFFORTS = ("low", "medium", "high", "xhigh", "max")  # Claude Code's levels
BUS_OFF = "the message bus can be tuned but not turned off"
KINDS = ("agent", "gate", "parallel", "branch")  # a step is one of these, by the key it has
END = "end"  # the end's id, for a branch's go_to
EARLIER = "is not this step or an earlier one"  # a loop's or a parallel block's condition
NOT_RUN = "has not run yet"  # a branch's condition
# What a file with steps says with its steps and end instead: section, field (None: all of it),
# and what says it.
SAID_BY_STEPS = (
    ("gates", "plan", "its steps (a gate)"),
    ("gates", "pr", "its steps (a gate)"),
    ("review", None, "its steps (an approver step)"),
    ("finish", "pr", "its end"),
)
# A branch's name as git takes it, roughly: no spaces, `..`, `//`, `@{` or the characters git
# refuses, and no trailing `/`, `.` or `.lock`.
BRANCH = re.compile(r"^(?![/-])(?!.*(\.\.|//|@\{))[^\s~^:?*\[\\]+(?<![/.])(?<!\.lock)$")
FIELD_PREFIX = re.compile(r"([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*): ")


class WorkflowError(Exception):
    """A workflow that cannot be found or used; the message names the file and the field."""


@dataclass
class Workflow:
    name: str
    description: str
    roles: dict[str, dict[str, Any]]
    team: dict[str, Any] = field(default_factory=dict)
    messaging: dict[str, Any] = field(default_factory=dict)
    gates: dict[str, Any] = field(default_factory=dict)
    review: dict[str, Any] = field(default_factory=dict)
    finish: dict[str, Any] = field(default_factory=dict)
    allow_weaker_lead: bool = False
    # The steps and the end; a file without steps is one step for its lead (stepped False).
    steps: list[dict[str, Any]] = field(default_factory=list)
    end: dict[str, Any] = field(default_factory=dict)
    stepped: bool = False
    source: str = ""  # the file
    origin: str = ""  # repo, user or built-in
    data: dict[str, Any] = field(default_factory=dict, repr=False)  # the file as read


@dataclass
class Problem:
    file: str
    reason: str


def schema_path() -> Path:
    return Path(str(resources.files("agentd") / "schemas" / "workflow.schema.json"))


@cache
def _validator() -> jsonschema.Draft202012Validator:
    return jsonschema.Draft202012Validator(json.loads(schema_path().read_text()))


def folders(project: str | Path | None = None) -> list[tuple[str, Path]]:
    """Where workflows are looked up, most specific first, with each folder's origin."""
    found = [("user", config.agents_home() / "workflows")]
    found.append(("built-in", Path(str(resources.files("agentd") / "workflows"))))
    if project:
        found.insert(0, ("repo", Path(project) / ".agents" / "workflows"))
    return found


def find(name: str, project: str | Path | None = None) -> Workflow:
    """The workflow `name`, looked up in the project, then the user's folder, then the
    packaged ones, and validated. Raises WorkflowError."""
    if not NAME.match(name or ""):
        raise WorkflowError(f"workflow name {name!r} must be lowercase letters, digits and dashes")
    for origin, folder in folders(project):
        for suffix in SUFFIXES:
            path = folder / f"{name}{suffix}"
            if path.is_file():
                return load(path, origin)
    known = ", ".join(sorted(_files(project))) or "none"
    raise WorkflowError(f"unknown workflow '{name}' (there are: {known})")


def available(project: str | Path | None = None) -> tuple[list[Workflow], list[Problem]]:
    """Every workflow that lookup would find, by name, and the files that failed to load."""
    found: list[Workflow] = []
    problems: list[Problem] = []
    for _name, (origin, path) in sorted(_files(project).items()):
        try:
            found.append(load(path, origin))
        except WorkflowError as exc:
            problems.append(Problem(str(path), str(exc).removeprefix(f"{path}: ")))
    return found, problems


def _files(project: str | Path | None) -> dict[str, tuple[str, Path]]:
    """Each name to the file lookup picks for it (the first folder, `.yaml` before `.yml`)."""
    files: dict[str, tuple[str, Path]] = {}
    for origin, folder in folders(project):
        if not folder.is_dir():
            continue
        for suffix in SUFFIXES:
            for path in sorted(folder.glob(f"*{suffix}")):
                if NAME.match(path.stem):
                    files.setdefault(path.stem, (origin, path))
    return files


def repo_config_path(project: str | Path) -> Path:
    """The repo's own settings, kept in the repo (spec, principle 8)."""
    return Path(project) / ".agents" / "config.yaml"


@dataclass
class RepoSettings:
    """What a project's `.agents/config.yaml` says about its workflows: the default workflow,
    the base branch (None: the remote's default), the commands `checks_pass` runs, the branches
    no workflow merges into (names, or patterns such as `release/*`) and whether a workflow's
    end may merge without the owner (off unless set)."""

    workflow: str | None = None
    base: str | None = None
    checks: list[str] = field(default_factory=list)
    protected_branches: list[str] = field(default_factory=list)
    allow_merge: bool = False


def repo_default(project: str | Path | None) -> str | None:
    """The repo's default workflow, `workflow:` in its `.agents/config.yaml`; None without
    one. Its other keys are left to whatever reads them, so a broken `checks` does not stop a
    lead. Raises WorkflowError naming the file when the file is broken; the name itself is
    checked when it is looked up."""
    data, where = _repo_file(project)
    return _repo_workflow(data, where)


def repo_settings(project: str | Path | None) -> RepoSettings:
    """The project's settings from its `.agents/config.yaml` in the folder; none without the
    file. Raises WorkflowError naming the file and the field."""
    data, where = _repo_file(project)
    return _repo_settings(data, where)


def parse_repo_settings(text: str, where: str) -> RepoSettings:
    """The settings from a config file's text, such as the one committed on the default branch,
    which a run reads (ADR 0016); `where` names it in the errors. Raises WorkflowError."""
    return _repo_settings(_repo_data(text, where), where)


def _repo_file(project: str | Path | None) -> tuple[dict[str, Any], str]:
    if not project:
        return {}, ""
    path = repo_config_path(project)
    if not path.is_file():
        return {}, str(path)
    try:
        text = path.read_text()
    except OSError as exc:
        raise WorkflowError(f"{path}: cannot be read ({exc.strerror})") from None
    return _repo_data(text, str(path)), str(path)


def _repo_data(text: str, where: str) -> dict[str, Any]:
    try:
        data = yaml.safe_load(text)
    except yaml.YAMLError as exc:
        mark = getattr(exc, "problem_mark", None)
        line = f" (line {mark.line + 1})" if mark else ""
        raise WorkflowError(f"{where}: not valid YAML{line}") from None
    if data is None:
        return {}
    if not isinstance(data, dict):
        raise WorkflowError(f"{where}: the repo's settings must be a mapping of fields")
    return data


def _repo_workflow(data: dict[str, Any], where: str) -> str | None:
    name = data.get("workflow")
    if name is not None and not isinstance(name, str):
        raise WorkflowError(f"{where}: workflow: must be a workflow's name")
    return name


def _repo_settings(data: dict[str, Any], where: str) -> RepoSettings:
    base = data.get("base")
    if base is not None and not (isinstance(base, str) and BRANCH.match(base)):
        raise WorkflowError(f"{where}: base: must be a branch's name, such as develop")
    checks = data.get("checks", [])
    if not (
        isinstance(checks, list) and all(isinstance(each, str) and each.strip() for each in checks)
    ):
        raise WorkflowError(
            f'{where}: checks: must be a list of commands, such as ["pnpm test", "pnpm lint"]'
        )
    protected = data.get("protected_branches", [])
    if not (
        isinstance(protected, list)
        and all(isinstance(each, str) and each.strip() for each in protected)
    ):
        raise WorkflowError(
            f"{where}: protected_branches: must be a list of branches, such as [main, release/*]"
        )
    allow = data.get("allow_merge", False)
    if not isinstance(allow, bool):
        raise WorkflowError(f"{where}: allow_merge: must be true or false")
    return RepoSettings(
        workflow=_repo_workflow(data, where),
        base=base,
        checks=checks,
        protected_branches=protected,
        allow_merge=allow,
    )


def load(path: Path, origin: str = "") -> Workflow:
    """Read and validate one workflow file. Raises WorkflowError naming the file."""
    try:
        text = path.read_text()
    except OSError as exc:
        raise WorkflowError(f"{path}: cannot be read ({exc.strerror})") from None
    try:
        data = parse(text)
    except WorkflowError as exc:
        raise WorkflowError(f"{path}: {exc}") from None
    try:
        _check(data, path.stem)
    except _Invalid as exc:
        raise WorkflowError(f"{path}: {exc}") from None
    return from_data(data, str(path), origin)


def from_data(data: dict[str, Any], source: str = "", origin: str = "") -> Workflow:
    """The workflow of a file's checked data (`load`), or of the data a run pinned when it
    started (step_runs.py)."""
    stepped = "steps" in data
    finish = data.get("finish") or {}
    return Workflow(
        name=data["name"],
        description=data["description"],
        roles=data.get("roles") or {},
        team=data.get("team") or {},
        messaging=data.get("messaging") or {},
        gates=data.get("gates") or {},
        review=data.get("review") or {},
        finish=finish,
        allow_weaker_lead=data.get("allow_weaker_lead", False),
        steps=data["steps"] if stepped else [{"id": LEAD, "agent": {"role": LEAD}}],
        end=data["end"]
        if stepped
        else {"action": "pull_request" if finish.get("pr", True) else "report"},
        stepped=stepped,
        source=source,
        origin=origin,
        data=data,
    )


def plans_itself(workflow: Workflow) -> bool:
    """Whether the workflow has the owner approve a plan of its own: a gate between two of its
    steps, or, without steps, `gates.plan`. The Plan first dial is not read then
    (plan_first.py)."""
    if not workflow.stepped:
        return workflow.gates.get("plan") is True
    work = [n for n, step in enumerate(workflow.steps) if "agent" in step or "parallel" in step]
    return any("gate" in step and work[0] < n < work[-1] for n, step in enumerate(workflow.steps))


def as_team(workflow: Workflow) -> Workflow | None:
    """The workflow as a lead that runs no steps takes it: one lead and its team
    (docs/workflows.md#outside-a-chat). A file with steps keeps its roles, messaging,
    questions, commits and curator; its steps and end say the rest: the plan waits for the
    owner when a gate follows the first agent step, a pull request is opened (after asking) when the
    end opens one or merges, the reviewer is the role of the last agent step that gives results,
    and workers have worktrees of their own when parallel steps or sub-agents do. None for a
    file with steps and no lead role, which only a chat runs. A file without steps is itself."""
    if not workflow.stepped:
        return workflow
    if LEAD not in workflow.roles:
        return None
    steps = workflow.steps
    agents = [
        step
        for top in steps
        for step in (top["parallel"]["steps"] if "parallel" in top else [top])
        if "agent" in step
    ]
    apart = [
        step["agent"]["sub_agents"]
        for step in agents
        if step["agent"].get("sub_agents", {}).get("worktrees") == "separate"
    ]
    team = dict(workflow.team)
    if apart or any("parallel" in top for top in steps):
        team["worktrees"] = "separate"
    delivers = workflow.end.get("action") in ("pull_request", "merge")
    first = next((n for n, step in enumerate(steps) if "agent" in step), len(steps))
    planned = first + 1 < len(steps) and "gate" in steps[first + 1]
    gates = {**workflow.gates, "plan": planned, "pr": delivers}
    review: dict[str, Any] = {"target": "none"}
    judges = [
        role
        for step in agents
        if step.get("results")
        and (role := step["agent"].get("role")) in workflow.roles
        and role != LEAD
    ]
    if judges:
        # A reviewer among sub-agents in worktrees of their own checks each of them.
        slices = any(judges[-1] in sub.get("roles", []) for sub in apart)
        review = {"reviewer": judges[-1], "target": "slices" if slices else "diff"}
    data = {key: value for key, value in workflow.data.items() if key not in ("steps", "end")}
    data.update(team=team, gates=gates, review=review, finish={**workflow.finish, "pr": delivers})
    return from_data(data, workflow.source, workflow.origin)


def parse(text: str) -> dict[str, Any]:
    """A workflow's fields from its YAML, unchecked. Raises WorkflowError."""
    try:
        data = yaml.safe_load(text)
    except yaml.YAMLError as exc:
        mark = getattr(exc, "problem_mark", None)
        where = f" (line {mark.line + 1})" if mark else ""
        raise WorkflowError(f"not valid YAML{where}") from None
    if not isinstance(data, dict):
        raise WorkflowError("a workflow must be a mapping of fields")
    return data


def dump(data: dict[str, Any]) -> str:
    """The workflow as YAML, its top-level fields in the schema's order (others after them)."""
    order = list(json.loads(schema_path().read_text())["properties"])
    ordered = {key: data[key] for key in order if key in data}
    ordered.update((key, value) for key, value in data.items() if key not in ordered)
    return yaml.safe_dump(ordered, sort_keys=False, allow_unicode=True, width=100)


def check(data: dict[str, Any], stem: str) -> tuple[str, str] | None:
    """None for a valid workflow to be saved as `<stem>.yaml`; else the first mistake as
    (field, message), the field dotted (`roles.lead.model`) or "" for the whole file."""
    try:
        _check(data, stem)
    except _Invalid as exc:
        return exc.field, exc.text
    return None


def save(folder: Path, data: dict[str, Any], text: str | None, *, replace: bool = False) -> Path:
    """Write the workflow into `folder` as `<name>.yaml` (or the `.yml` already there): `text`
    as given, so its comments are kept, else `data` as YAML. Refuses an invalid workflow, and
    one whose file exists unless `replace`. Raises WorkflowError."""
    name = data.get("name")
    if not isinstance(name, str) or not NAME.match(name):
        raise WorkflowError("name: lowercase letters, digits and dashes, the file's name")
    mistake = check(data, name)
    if mistake is not None:
        field, message = mistake
        raise WorkflowError(f"{field}: {message}" if field else message)
    path = place(folder, name, replace=replace)
    write_file(path, text if text is not None else dump(data))
    return path


def place(folder: Path, name: str, *, replace: bool = False) -> Path:
    """The file the workflow `name` is saved to in `folder`. Raises WorkflowError when it exists,
    unless `replace`."""
    existing = [folder / f"{name}{suffix}" for suffix in SUFFIXES]
    path = next((each for each in existing if each.is_file()), existing[0])
    if path.exists() and not replace:
        raise WorkflowError(f"a workflow '{name}' is already in {folder}; choose another name")
    return path


def write_file(path: Path, text: str) -> None:
    """Write a file of the repo's or the user's `.agents/`, whole or not at all."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.stem}.", suffix=".tmp")
    try:
        # mkstemp makes the file private; a workflow is a plain file like the repo's others.
        # (Not the umask's mode: reading the umask changes it for every thread meanwhile.)
        os.fchmod(fd, 0o644)
        with os.fdopen(fd, "w", encoding="utf-8") as out:
            out.write(text)
        os.replace(temp, path)
    except BaseException:
        Path(temp).unlink(missing_ok=True)
        raise


class _Invalid(Exception):
    """A mistake: its message, and the field it is about ("" for the whole file), taken from
    the message's `field: ` prefix unless given."""

    def __init__(self, message: str, field: str | None = None) -> None:
        super().__init__(message)
        prefix = FIELD_PREFIX.match(message)
        self.field = field if field is not None else (prefix.group(1) if prefix else "")
        self.text = message[prefix.end() :] if prefix and field is None else message


def _check(data: dict[str, Any], stem: str) -> None:
    """The mistakes with messages of their own, then the schema, then the lead's strength."""
    messaging = data.get("messaging")
    off = messaging is False or (isinstance(messaging, str) and messaging.lower() == "off")
    if off or (isinstance(messaging, dict) and messaging.get("enabled") is False):
        raise _Invalid(f"messaging: {BUS_OFF}")
    team = data.get("team")
    if isinstance(team, dict) and team.get("max_subagents") == 0:
        raise _Invalid("team.max_subagents: a team needs at least one sub-agent")
    name = data.get("name")
    if isinstance(name, str) and name != stem:
        raise _Invalid(f"name '{name}' must match the file name '{stem}'", field="name")
    stepped = "steps" in data
    if stepped:
        _check_said_by_steps(data)
        _check_kinds(data["steps"])
    elif "end" in data:
        raise _Invalid(
            "end: a workflow without steps ends as its finish says; add steps or remove it"
        )
    roles = data.get("roles")
    if isinstance(roles, dict):
        if LEAD not in roles and not stepped:
            raise _Invalid("roles: a workflow needs a lead role")
        for role, values in roles.items():
            if not isinstance(values, dict):
                continue
            for key in ("model", "advisor"):
                model = values.get(key)
                if isinstance(model, str) and rank(model) is None:
                    raise _Invalid(
                        f"roles.{role}.{key}: unknown model '{model}'"
                        f" (use {', '.join(RANKS)} or a full id such as claude-sonnet-5)"
                    )
            effort = values.get("effort")
            if isinstance(effort, str) and effort not in EFFORTS:
                raise _Invalid(
                    f"roles.{role}.effort: unknown effort '{effort}' (use {', '.join(EFFORTS)})"
                )
        review = data.get("review")
        reviewer = review.get("reviewer") if isinstance(review, dict) else None
        if isinstance(reviewer, str) and reviewer not in roles:
            raise _Invalid(f"review.reviewer: '{reviewer}' is not one of the roles")
    errors = sorted(_validator().iter_errors(data), key=lambda e: _path_key(e.absolute_path))
    if errors:
        raise _Invalid(_message(errors[0]))
    if stepped:
        _check_steps(data["steps"], data["end"])
    if not data.get("allow_weaker_lead") and LEAD in data.get("roles", {}):
        _check_lead(data["roles"])


def _path_key(path: Any) -> list[tuple[int, Any]]:
    """A schema error's place, sortable: list indexes and field names never compared."""
    return [(0, part) if isinstance(part, int) else (1, part) for part in path]


def _check_said_by_steps(data: dict[str, Any]) -> None:
    for section, key, what in SAID_BY_STEPS:
        values = data.get(section)
        if values is None or (key is not None and not (isinstance(values, dict) and key in values)):
            continue
        where = f"{section}.{key}" if key else section
        raise _Invalid(f"{where}: a workflow with steps says this with {what}")


def _check_kinds(steps: Any) -> None:
    """Each step has one of KINDS, so the schema checks it as that kind."""
    if not isinstance(steps, list):
        return
    for index, step in enumerate(steps):
        if not isinstance(step, dict):
            continue
        kinds = [kind for kind in KINDS if kind in step]
        if len(kinds) != 1:
            extra = f", not {' and '.join(kinds)}" if kinds else ""
            raise _Invalid(f"steps.{index}: a step is one of {_or(KINDS)}{extra}")


def _or(words: Any) -> str:
    words = list(words)
    return ", ".join(words[:-1]) + f" or {words[-1]}" if len(words) > 1 else "".join(words)


def _check_steps(steps: list[dict[str, Any]], end: dict[str, Any]) -> None:
    """What the schema cannot see: ids, where loops and branches go, and the steps and results
    that conditions name."""
    place: dict[str, int] = {}  # each id to the index of its top-level step
    results: dict[str, list[str]] = {}
    top: set[str] = set()  # the ids a loop or a branch may go to
    for index, step in enumerate(steps):
        inner = step["parallel"]["steps"] if "parallel" in step else []
        each = [(f"steps.{index}", step)]
        each += [(f"steps.{index}.parallel.steps.{n}", sub) for n, sub in enumerate(inner)]
        for where, one in each:
            step_id = one["id"]
            if step_id == END:
                raise _Invalid(f"{where}.id: '{END}' is the end's; give the step another id")
            if step_id in place:
                raise _Invalid(f"{where}.id: '{step_id}' is the id of another step")
            place[step_id] = index
            results[step_id] = one.get("results", [])
        top.add(step["id"])
    known = _Known(place, results)
    for index, step in enumerate(steps):
        where = f"steps.{index}"
        if "agent" in step:
            _check_agent(step["agent"], f"{where}.agent")
        elif "gate" in step and not ({"show", "ask"} & step["gate"].keys()):
            raise _Invalid(f"{where}.gate: give what to show, a question or both")
        elif "parallel" in step:
            block = step["parallel"]
            for n, sub in enumerate(block["steps"]):
                if "loop" in sub:
                    raise _Invalid(
                        f"{where}.parallel.steps.{n}.loop: a loop goes on the whole parallel"
                        " block, not inside it"
                    )
                if "done_means" in sub:
                    raise _Invalid(
                        f"{where}.parallel.steps.{n}.done_means: a parallel step is not checked by"
                        " itself; put it on the step after the block"
                    )
                _check_agent(sub["agent"], f"{where}.parallel.steps.{n}.agent")
            if "until" in block and block.get("wait") != "first":
                raise _Invalid(
                    f"{where}.parallel.until: only `wait: first` has a condition; a loop on the"
                    " block judges the work of all"
                )
            if "until" in block:
                known.check(block["until"], f"{where}.parallel.until", index, EARLIER)
        elif "branch" in step:
            branch = step["branch"]
            for n, case in enumerate(branch["cases"]):
                known.check(case["when"], f"{where}.branch.cases.{n}.when", index - 1, NOT_RUN)
                _check_forward(case["go_to"], f"{where}.branch.cases.{n}.go_to", top, place, index)
            if "otherwise" in branch:
                _check_forward(branch["otherwise"], f"{where}.branch.otherwise", top, place, index)
        if "loop" in step:
            loop = step["loop"]
            back = loop.get("back_to", step["id"])
            if back not in top or place[back] > index:
                raise _Invalid(f"{where}.loop.back_to: '{back}' {EARLIER}")
            known.check(loop["until"], f"{where}.loop.until", index, EARLIER)
    if "when" in end:
        known.check(end["when"], "end.when", len(steps))


def _check_agent(agent: dict[str, Any], where: str) -> None:
    if not ({"role", "instructions"} & agent.keys()):
        raise _Invalid(f"{where}: give a role, instructions or both")
    model = agent.get("model")
    # Without a program the step may run on Claude, whose models are known here.
    if model is not None and agent.get("program", "claude") == "claude" and rank(model) is None:
        raise _Invalid(
            f"{where}.model: unknown model '{model}' (use {', '.join(RANKS)}, a full id such as"
            " claude-sonnet-5, or name the step's program)"
        )
    sub = agent.get("sub_agents")
    if sub is None:
        return
    if sub["from"] == "roles" and not sub.get("roles"):
        raise _Invalid(f"{where}.sub_agents: name the roles it may start, or take from own too")
    if sub["from"] == "own" and "roles" in sub:
        raise _Invalid(f"{where}.sub_agents.roles: from own starts no saved roles")


def _check_forward(target: str, where: str, top: set[str], place: dict[str, int], index: int):
    if target != END and (target not in top or place[target] <= index):
        raise _Invalid(f"{where}: '{target}' is not a later step; a branch only goes forward")


@dataclass
class _Known:
    """The steps' places and declared results, for the conditions that name them."""

    place: dict[str, int]
    results: dict[str, list[str]]

    def check(self, conditions: Any, where: str, last: int, late: str = "") -> None:
        """Each result condition names a step at or before `last` (else: it `late`) that
        declares the result."""
        for condition in conditions if isinstance(conditions, list) else [conditions]:
            for pattern in (
                condition.get("allowed_paths", []) if isinstance(condition, dict) else []
            ):
                if pattern.startswith("/") or ".." in pattern.split("/"):
                    raise _Invalid(
                        f"{where}.allowed_paths: '{pattern}' is no path from the repository's"
                        " top (none starts with / or has ..)"
                    )
            if not (isinstance(condition, dict) and "step" in condition):
                continue
            step, result = condition["step"], condition["result"]
            if step not in self.place:
                raise _Invalid(f"{where}: no step '{step}'")
            if self.place[step] > last:
                raise _Invalid(f"{where}: step '{step}' {late}")
            declared = self.results[step]
            if not declared:
                raise _Invalid(f"{where}: step '{step}' gives no results")
            if result not in declared:
                raise _Invalid(f"{where}: step '{step}' gives {_or(declared)}, not '{result}'")


def _check_lead(roles: dict[str, dict[str, Any]]) -> None:
    lead = roles[LEAD].get("model")
    if lead is None:
        return
    for role, values in roles.items():
        model = values.get("model")
        if role != LEAD and model and rank(model) > rank(lead):
            raise _Invalid(
                f"roles.lead.model: the lead runs on {lead}, weaker than {role} ({model});"
                " give the lead a model at least as strong, or set allow_weaker_lead: true"
            )


def rank(model: str) -> int | None:
    """The model's strength (RANKS), for an alias or a full id; None: an unknown model."""
    if model in RANKS:
        return RANKS[model]
    match = FULL_ID.match(model)
    return RANKS[match.group(1)] if match else None


def _message(error: jsonschema.ValidationError) -> str:
    where = ".".join(str(part) for part in error.absolute_path)
    if error.validator == "additionalProperties":
        allowed = error.schema.get("properties", {})
        extra = sorted(key for key in error.instance if key not in allowed)
        text = f"unknown field '{extra[0]}' (use: {', '.join(allowed)})"
    elif error.validator in ("anyOf", "oneOf") and "x-mistake" in error.schema:
        text = error.schema["x-mistake"]  # the schema's words for a choice that matched none
    else:
        text = error.message
    return f"{where}: {text}" if where else text
