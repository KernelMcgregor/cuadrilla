"""Roles: a markdown prompt plus a few defaults, in the spirit of Claude Code agents.

Lookup order, first hit wins:
  for an agent in a task, its task's roles (generated from its workflow, task_workflow.py)
  ->  <project>/.orch/roles/<name>.md  ->  $ORCH_HOME/roles/<name>.md
  ->  <project>/.agents/agents/vendor/<set>/<name>.md, reviewed only  ->  packaged defaults

A vendored agent definition is a Claude Code agent file copied from another project. Its set's
vendor.toml lists the `reviewed` ones, the only ones that are roles, and may hold a
`[role.<name>]` table of the keys below, merged over the file's frontmatter, so that the file
stays as it is upstream. Keys only Claude Code reads (`name`, `color`, ...) are left out, as is
`model: inherit`. Sets are read in name order; the first with the name wins.

Frontmatter keys (all optional):
  description  one line shown in listings
  lead         "true" gives the agent the orchestrator MCP tools so it can run sub-agents
  worktree     "false" makes the agent work in the project checkout by default
  provider     default provider for the role
  model        default model for the role; with `effort` and `advisor` it wins over the
               tier settings, for agents of the role's provider (settings.resolve)
  effort       default effort for the role
  advisor      model for Claude's advisor tool (`--advisor`); other providers ignore it
  output_schema  a JSON Schema file for the final answer when an agent hands off to another
               (MCP spawn_agent/send_message); looked up like roles, first hit wins.
               `none` or absent: free text
  owns         `src/api/, docs/api.md`: the only paths, relative to the agent's working
               directory, that its file-writing tools may change (ownership_guard.py); used
               when a spawn names no `owned_paths`, which may only narrow them. Absent: no
               restriction. Only a provider that enforces ownership can run the role
  skills       comma-separated skills an agent of the role starts with when its lead routes
               none (skill_routing.py)
  workflow     the workflow a task's role was generated from; its model, effort and advisor
               then apply to Claude agents only (settings.resolve)

Loadout keys (`tools`, `mcp`, `setting_sources`, `slash_commands`, `codex_user_config`,
`opencode_user_config`, `memory`, `tool_search`) declare what the agent loads besides this
prompt; see loadout.py. A role that declares none gets the fallback there: no user-level
settings, plugins, skills or MCP servers; OpenCode alone keeps its global configuration
(`opencode_user_config`), its MCP servers still left out.
"""

from __future__ import annotations

import json
import tomllib
from dataclasses import dataclass, field
from importlib import resources
from pathlib import Path
from typing import Protocol

from . import config, skills
from .loadout import KEYS as LOADOUT_KEYS

VENDOR = (".agents", "agents", "vendor")
MANIFEST = "vendor.toml"
# The frontmatter keys of a role, the only ones a vendored agent definition gives its role.
KEYS = frozenset(
    {"description", "lead", "worktree", "provider", "model", "effort", "advisor"}
    | {"output_schema", "owns", "skills", "workflow", *LOADOUT_KEYS}
)


@dataclass
class Role:
    name: str
    prompt: str
    description: str = ""
    lead: bool = False
    worktree: bool = True
    provider: str | None = None
    model: str | None = None
    effort: str | None = None
    advisor: str | None = None  # Claude's advisor tool model
    loadout: dict[str, str] = field(default_factory=dict)  # declared loadout keys only
    source: str = ""  # the role file, for error messages
    output_schema: str | None = None  # schema file name; None: free text
    owns: list[str] | None = None  # owned paths as written, checked at spawn; None: no limit
    skills: list[str] = field(default_factory=list)  # routed when the lead routes none
    workflow: str | None = None  # the workflow it was generated from (task_workflow.py)


class SchemaError(Exception):
    """A role's output schema that cannot be used; the message names the role and file."""


class Credit(Protocol):
    """How a provider's agents credit its CLI (a provider's `credit`, providers/kit.py):
    `link`, the CLI credited after cuadrilla in the closing line of a pull request
    description, and `trailer_rule`, how a commit's Co-Authored-By trailer names cuadrilla
    (`{project}`: the project's name)."""

    link: str
    trailer_rule: str


def attribution(credit: Credit | None, *, bot_coauthor: bool) -> str:
    """The system prompt section on attribution lines for an agent of a provider with this
    credit (the provider's `credit`).

    Every agent's system prompt carries it after the role prompt (a role file overrides only
    the prompt) and so does the orchestrator's session. Empty without a credit.
    `bot_coauthor` (the setting `bot_coauthor`) adds the project bot's trailer to every commit
    message; without it, or without a bot (config.BOT_NAME), the section is the one from
    before that setting.
    """
    if credit is None:
        return ""
    bot_coauthor = bot_coauthor and bot_trailer() is not None
    project = config.PROJECT_NAME
    line = f"🤖 Generated with [{project}]({config.PROJECT_URL}) + {credit.link}"
    others = f"the pull request line below nor ` via {project}`"
    if bot_coauthor:
        others += f", and not the `{config.BOT_NAME}` trailer below either"
    section = (
        "## Attribution\n"
        "This is the owner's instruction for attribution lines and takes precedence over the "
        "default or user-configured attribution guidance of your CLI (such as a system reminder "
        "naming the CLI alone).\n"
        "The one exception: if your CLI says its attribution lines are set by an organization's "
        "managed settings or apply even if the user's instructions say otherwise, use exactly "
        f"those lines instead: add neither {others}.\n"
        f"- End every pull request description you write with exactly this line:\n  {line}\n"
        f"- In commit messages, {credit.trailer_rule.format(project=project)}"
    )
    if not bot_coauthor:
        return section
    return (
        f"{section}\n"
        "- In every commit message you write, add this trailer as an additional line, exactly "
        f"as written (no ` via {project}`): besides your CLI's trailer, and also when you add "
        "none of your own. It is the one line given here, so it is not an invented trailer or "
        f"email:\n  {bot_trailer()}"
    )


def bot_trailer() -> str | None:
    """The Co-Authored-By trailer that credits the project's GitHub App bot (config.BOT_*);
    None while the project has no bot."""
    if not config.BOT_NAME or not config.BOT_EMAIL:
        return None
    return f"Co-Authored-By: {config.BOT_NAME} <{config.BOT_EMAIL}>"


def _parse(name: str, text: str, source: str) -> Role:
    meta: dict[str, str] = {}
    body = text
    if text.startswith("---"):
        _, header, body = text.split("---", 2)
        for line in header.strip().splitlines():
            key, _, value = line.partition(":")
            meta[key.strip()] = value.strip()
    return _role(name, meta, body, source)


def _role(name: str, meta: dict[str, str], body: str, source: str) -> Role:
    return Role(
        name=name,
        prompt=body.strip(),
        description=meta.get("description", ""),
        lead=meta.get("lead", "false").lower() == "true",
        worktree=meta.get("worktree", "true").lower() != "false",
        provider=meta.get("provider") or None,
        model=meta.get("model") or None,
        effort=meta.get("effort") or None,
        advisor=meta.get("advisor") or None,
        # An empty value is kept so that it is reported, not read as "unrestricted".
        loadout={key: meta[key] for key in LOADOUT_KEYS if key in meta},
        source=source,
        output_schema=None
        if meta.get("output_schema", "none").lower() in ("", "none")
        else meta["output_schema"],
        # Present but empty stays a list, refused at spawn rather than read as "unrestricted".
        owns=[path.strip() for path in meta["owns"].split(",")] if "owns" in meta else None,
        skills=[name.strip() for name in meta.get("skills", "").split(",") if name.strip()],
        workflow=meta.get("workflow") or None,
    )


def _vendored(project_path: str | Path | None) -> dict[str, Role]:
    """The project's reviewed vendored agent definitions, as roles. A set without a readable
    vendor.toml has none reviewed; a reviewed name that is not a plain file name, or whose
    file cannot be read, is left out."""
    root = Path(project_path).joinpath(*VENDOR) if project_path else None
    if root is None or not root.is_dir():
        return {}
    found: dict[str, Role] = {}
    for set_dir in sorted(path for path in root.iterdir() if path.is_dir()):
        try:
            data = tomllib.loads((set_dir / MANIFEST).read_text(encoding="utf-8"))
        except OSError, UnicodeDecodeError, tomllib.TOMLDecodeError:
            continue
        reviewed = data.get("reviewed")
        tables = data.get("role")
        tables = tables if isinstance(tables, dict) else {}
        for name in reviewed if isinstance(reviewed, list) else []:
            if not isinstance(name, str) or name in found or not _plain(name):
                continue
            table = tables.get(name)
            role = _from_vendored(name, set_dir / f"{name}.md", table)
            if role is not None:
                found[name] = role
    return found


def _plain(name: str) -> bool:
    """Whether `name` is a file name that stays in its folder: no separator, not . or .."""
    return name not in ("", ".", "..") and "/" not in name and "\\" not in name


def _from_vendored(name: str, path: Path, table: object) -> Role | None:
    """The role of a vendored agent file with its `[role.<name>]` table merged over its
    frontmatter, or None for a file that cannot be read."""
    try:
        meta = skills.frontmatter(path, table if isinstance(table, dict) else None)
        body = skills.body(path)
    except OSError, UnicodeDecodeError, ValueError:
        return None
    if meta.get("model") == "inherit":  # Claude Code's "the parent's model": no role model
        del meta["model"]
    values = {key: _text(value) for key, value in meta.items() if key in KEYS}
    return _role(name, values, body, str(path))


def _text(value: object) -> str:
    """A YAML or TOML value as the text a role file would hold."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, list):
        return ", ".join(str(item) for item in value)
    return "" if value is None else str(value)


def _packaged_root():
    return resources.files("agentd") / "roles"


def _packaged() -> dict[str, str]:
    return {
        entry.name.removesuffix(".md"): entry.read_text(encoding="utf-8")
        for entry in _packaged_root().iterdir()
        if entry.name.endswith(".md")
    }


def _user_files(filename: str, project_path: str | Path | None) -> list[Path]:
    candidates = []
    if project_path:
        candidates.append(Path(project_path) / ".orch" / "roles" / filename)
    candidates.append(config.user_roles_dir() / filename)
    return candidates


def output_schema(role: Role, project_path: str | Path | None = None) -> dict | None:
    """The role's default output schema, or None for free text. Raises SchemaError."""
    if role.output_schema is None:
        return None
    filename = role.output_schema
    where = f"role '{role.name}' ({role.source}): output_schema `{filename}`"
    if Path(filename).name != filename:
        raise SchemaError(f"{where} must be a file name next to the role file, not a path")
    found = [path for path in _user_files(filename, project_path) if path.is_file()]
    entry = found[0] if found else _packaged_root() / filename
    if not entry.is_file():
        raise SchemaError(f"{where} not found in .orch/roles, $ORCH_HOME/roles or the package")
    try:
        schema = json.loads(entry.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise SchemaError(f"{where}: cannot read {entry}: {exc}") from None
    if not isinstance(schema, dict):
        raise SchemaError(f"{where}: {entry} must hold a JSON object")
    return schema


def load(name: str, project_path: str | Path | None = None, task_dir: Path | None = None) -> Role:
    """The role `name`: from the task's roles (`task_dir`, task_workflow.py) first, then the
    project's, the user's, the project's vendored and the packaged ones. Raises KeyError for an
    unknown one."""
    task_file = [task_dir / f"{name}.md"] if task_dir else []
    for path in [*task_file, *_user_files(f"{name}.md", project_path)]:
        if path.is_file():
            return _parse(name, path.read_text(encoding="utf-8"), str(path))
    if vendored := _vendored(project_path).get(name):
        return vendored
    packaged = _packaged()
    if name not in packaged:
        raise KeyError(f"unknown role '{name}' (available: {', '.join(sorted(packaged))})")
    return _parse(name, packaged[name], f"packaged role '{name}'")


def available(project_path: str | Path | None = None) -> list[Role]:
    names = set(_packaged()) | set(_vendored(project_path))
    for directory in (
        config.user_roles_dir(),
        Path(project_path) / ".orch" / "roles" if project_path else None,
    ):
        if directory and directory.is_dir():
            names.update(path.stem for path in directory.glob("*.md"))
    return [load(name, project_path) for name in sorted(names)]
