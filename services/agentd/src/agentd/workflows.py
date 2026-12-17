"""Workflow files: per task, the roles and their models, the team, the message bus policy, the
gates, the review and the finish (docs/workflows.md).

Lookup order, first hit wins:
  <project>/.agents/workflows/<name>.yaml  ->  ~/.agents/workflows/<name>.yaml
  (config.agents_user_dir)  ->  packaged defaults
`.yml` is read too. A lead with no workflow of its own takes its task's, then the repo's default
(`workflow:` in <project>/.agents/config.yaml, repo_default), then the built-in `default`.
The JSON Schema is schemas/workflow.schema.json; a few mistakes are caught before it, with
messages of their own: an unknown model, a lead weaker than its workers, the message bus turned
off and a team of zero.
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
NAME = re.compile(r"^[a-z0-9][a-z0-9-]*$")
LEAD = "lead"
# Claude models from weakest to strongest; `opusplan` plans with Opus (Sonnet afterwards).
RANKS = {"haiku": 1, "sonnet": 2, "opus": 3, "opusplan": 3, "fable": 4}
FULL_ID = re.compile(r"^claude-(fable|opus|sonnet|haiku)(-[a-z0-9.]+)+$")
EFFORTS = ("low", "medium", "high", "xhigh", "max")  # Claude Code's levels
BUS_OFF = "the message bus can be tuned but not turned off"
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
    found = [("user", config.agents_user_dir() / "workflows")]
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


def repo_default(project: str | Path | None) -> str | None:
    """The repo's default workflow, `workflow:` in its `.agents/config.yaml`; None without
    one. Its other keys are left to whatever reads them. Raises WorkflowError naming the file
    when the file is broken; the name itself is checked when it is looked up."""
    if not project:
        return None
    path = repo_config_path(project)
    if not path.is_file():
        return None
    data = _read(path)
    if data is None:
        return None
    if not isinstance(data, dict):
        raise WorkflowError(f"{path}: the repo's settings must be a mapping of fields")
    name = data.get("workflow")
    if name is None:
        return None
    if not isinstance(name, str):
        raise WorkflowError(f"{path}: workflow: must be a workflow's name")
    return name


def _read(path: Path) -> Any:
    """A YAML file's data. Raises WorkflowError naming the file."""
    try:
        return yaml.safe_load(path.read_text())
    except OSError as exc:
        raise WorkflowError(f"{path}: cannot be read ({exc.strerror})") from None
    except yaml.YAMLError as exc:
        mark = getattr(exc, "problem_mark", None)
        where = f" (line {mark.line + 1})" if mark else ""
        raise WorkflowError(f"{path}: not valid YAML{where}") from None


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
    return Workflow(
        name=data["name"],
        description=data["description"],
        roles=data["roles"],
        team=data.get("team") or {},
        messaging=data.get("messaging") or {},
        gates=data.get("gates") or {},
        review=data.get("review") or {},
        finish=data.get("finish") or {},
        allow_weaker_lead=data.get("allow_weaker_lead", False),
        source=str(path),
        origin=origin,
        data=data,
    )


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
    existing = [folder / f"{name}{suffix}" for suffix in SUFFIXES]
    path = next((each for each in existing if each.is_file()), existing[0])
    if path.exists() and not replace:
        raise WorkflowError(f"a workflow '{name}' is already in {folder}; choose another name")
    folder.mkdir(parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(dir=folder, prefix=f".{name}.", suffix=".tmp")
    try:
        # mkstemp makes the file private; a workflow is a plain file like the repo's others.
        # (Not the umask's mode: reading the umask changes it for every thread meanwhile.)
        os.fchmod(fd, 0o644)
        with os.fdopen(fd, "w", encoding="utf-8") as out:
            out.write(text if text is not None else dump(data))
        os.replace(temp, path)
    except BaseException:
        Path(temp).unlink(missing_ok=True)
        raise
    return path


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
    roles = data.get("roles")
    if isinstance(roles, dict):
        if LEAD not in roles:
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
    errors = sorted(_validator().iter_errors(data), key=lambda e: list(e.absolute_path))
    if errors:
        raise _Invalid(_message(errors[0]))
    if not data.get("allow_weaker_lead"):
        _check_lead(data["roles"])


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
    else:
        text = error.message
    return f"{where}: {text}" if where else text
