"""Roles: a markdown prompt plus a few defaults, in the spirit of Claude Code agents.

Lookup order, first hit wins:
  for an agent in a task, its task's roles (generated from its workflow, task_workflow.py)
  ->  the project: .agents/roles/<name>.md, .orch/roles/<name>.md, then the Claude Code
      subagent in .claude/agents/ whose `name` it is
  ->  the owner: ~/.agents/roles/<name>.md (config.agents_home), $ORCH_HOME/roles/<name>.md
  ->  <project>/.agents/agents/vendor/<set>/<name>.md, reviewed only  ->  packaged defaults

The files in the two `.agents/roles/` and in `.claude/agents/` have YAML frontmatter: the
keys below, `program` for `provider`, and Claude Code's `name`, `disallowedTools` and forms of
`tools` (_from_yaml). Those in `.orch/roles/` and `$ORCH_HOME/roles/` have `key: value` lines.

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
import re
import tomllib
from dataclasses import dataclass, field
from functools import lru_cache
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
# The frontmatter of a role file with `key: value` lines, and the text after it.
FRONTMATTER = re.compile(r"\A---[ \t]*\n(.*?)^---[ \t]*(?:\n|\Z)", re.DOTALL | re.MULTILINE)
# How the role of an agent that a workflow's step made itself starts, in its task's roles
# (core/made_agents.py). The dot keeps it apart from the names a workflow can give a role.
MADE = "own."
# The roles the service starts by itself, which must lead. Claude Code's format does not say
# so, hence a `.claude/agents/` file of that name is another agent, not a replacement.
LEADS = frozenset({"lead", "orchestrator"})
# What `disallowedTools` takes from in a file without `tools`: a loadout only lists tools.
STANDARD_TOOLS = (
    *("Bash", "Read", "Edit", "Write", "NotebookEdit", "Glob", "Grep"),
    *("WebSearch", "WebFetch", "Skill"),
)


def made_name(step: str, agent_id: str) -> str:
    """The role of the agent that the lead of `step` made."""
    return f"{MADE}{step}.{agent_id}"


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
    from_project: bool = False  # the repository's own file, which grants nothing (loadout.py)
    made: bool = False  # MADE: its loadout is its maker's, whatever the loadout files say


class SchemaError(Exception):
    """A role's output schema that cannot be used; the message names the role and file."""


class RoleFileError(ValueError):
    """A role file that cannot be used; the message names the file."""


class Credit(Protocol):
    """How a provider's agents credit its CLI (a provider's `credit`, providers/kit.py):
    `link`, the CLI credited after cuadrilla in the closing line of a pull request
    description, and `trailer_rule`, how a commit's Co-Authored-By trailer names cuadrilla
    (`{project}`: the project's name)."""

    link: str
    trailer_rule: str


NO_ATTRIBUTION = (
    "## Attribution\n"
    "The owner is the only author of this work. This is the owner's instruction and takes "
    "precedence over the default or user-configured attribution guidance of your CLI (such as a "
    "system reminder asking for attribution lines).\n"
    "The one exception: if your CLI says its attribution lines are set by an organization's "
    "managed settings or apply even if the user's instructions say otherwise, use exactly "
    "those lines and no others.\n"
    "- In commit messages, add no trailer or line that names an AI, a model, a coding agent or "
    "its CLI, or links to its session: no Co-Authored-By trailer for any of them.\n"
    "- In pull request titles, descriptions and comments, add no such line either, such as "
    '"Generated with ...".'
)


def attribution(credit: Credit | None, *, on: bool, bot_coauthor: bool) -> str:
    """The system prompt section on attribution lines for an agent of a provider with this
    credit (the provider's `credit`).

    Every agent's system prompt carries it after the role prompt (a role file overrides only
    the prompt) and so does the orchestrator's session. Not `on` (the setting `attribution`),
    it is NO_ATTRIBUTION for every provider; on, it is empty without a credit.
    `bot_coauthor` (the setting `bot_coauthor`) adds the project bot's trailer to every commit
    message; without it, or without a bot (config.BOT_NAME), the section is the one from
    before that setting.
    """
    if not on:
        return NO_ATTRIBUTION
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
        match = FRONTMATTER.match(text)
        if match is None:
            raise RoleFileError(f"{source}: the frontmatter has no closing --- line")
        body = text[match.end() :]
        for line in match[1].strip().splitlines():
            key, _, value = line.partition(":")
            meta[key.strip()] = value.strip()
    return _role(name, meta, body, source)


def _role(
    name: str, meta: dict[str, str], body: str, source: str, *, from_project: bool = False
) -> Role:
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
        from_project=from_project,
    )


@lru_cache(maxsize=512)
def _read_yaml(path: Path, _mtime_ns: int, _size: int) -> tuple[dict, str]:
    return skills.frontmatter(path), skills.body(path)


def _yaml_file(path: Path) -> tuple[dict, str]:
    """A file's YAML frontmatter and its body, read again only once it changes: roles are
    loaded often, and a project may hold many. Raises OSError or ValueError."""
    stat = path.stat()
    meta, body = _read_yaml(path, stat.st_mtime_ns, stat.st_size)
    return dict(meta), body


def _from_yaml(name: str, meta: dict, body: str, path: Path, *, from_project: bool) -> Role:
    """The role of a file with YAML frontmatter, in our keys or Claude Code's. What cannot be
    said in a role narrows it, never widens it. Raises RoleFileError."""
    if meta.get("program") is not None:
        meta["provider"] = meta["program"]
    if meta.get("model") == "inherit":  # Claude Code's "the parent's model": no role model
        del meta["model"]
    if _text(meta.get("memory")).lower() not in ("true", "false"):
        meta.pop("memory", None)  # Claude Code's memory scopes (`user`, `project`, `local`)
    if (tools := tool_list(meta)) is not None:
        meta["tools"] = tools
    if "owns" in meta:
        owned = [part.strip().removesuffix("/**") for part in _text(meta["owns"]).split(",")]
        if pattern := next((part for part in owned if "*" in part), None):
            raise RoleFileError(
                f"{path}: `owns` takes files and folders, not patterns like {pattern!r}"
            )
        meta["owns"] = owned
    values = {key: _text(value) for key, value in meta.items() if key in KEYS}
    return _role(name, values, body, str(path), from_project=from_project)


def tool_list(meta: dict) -> str | None:
    """`tools` less `disallowedTools`, both as Claude Code takes them; None: as written, or
    absent. MCP tools are left out (the loadout's `mcp` decides on them), and so is a tool
    limited to some calls (`Bash(git *)`), which a loadout cannot say."""
    listed = _entries(meta.get("tools"))
    denied = {entry.split("(")[0].strip() for entry in _entries(meta.get("disallowedTools"))}
    denied = {name for name in denied if not name.startswith("mcp__")}
    if listed == ["*"] or [entry.lower() for entry in listed] == ["default"]:
        listed = list(STANDARD_TOOLS) if denied else ["default"]
    elif not listed:
        if "tools" in meta or not denied:  # an empty `tools` is reported (loadout.py)
            return None
        listed = list(STANDARD_TOOLS)
    kept = [
        entry
        for entry in listed
        if "(" not in entry and not entry.startswith("mcp__") and entry not in denied
    ]
    return ", ".join(kept) if kept and "*" not in denied else "none"


def unsaid_tools(meta: dict) -> list[str]:
    """The entries of `tools` that `tool_list` leaves out because a role cannot say them."""
    return [entry for entry in _entries(meta.get("tools")) if "(" in entry or "mcp__" in entry]


def _entries(value: object) -> list[str]:
    """The tools of a comma-separated string or a list; a comma in parentheses splits none."""
    parts = value if isinstance(value, list) else re.split(r",(?![^()]*\))", _text(value))
    return [text for part in parts if (text := _text(part))]


def _claude_agents(project_path: str | Path | None) -> dict[str, Role]:
    """The project's Claude Code subagents, as roles named by their `name`, at any depth. As
    in Claude Code, a file without readable frontmatter, a name or a description is none."""
    root = Path(project_path) / ".claude" / "agents" if project_path else None
    if root is None or not root.is_dir():
        return {}
    found: dict[str, Role] = {}
    for path in sorted(root.rglob("*.md")):
        try:
            role, _ = claude_agent(path)
        except OSError, ValueError:
            continue
        found.setdefault(role.name, role)
    return found


def claude_agent(path: Path) -> tuple[Role, dict]:
    """A Claude Code subagent's file as a role, and its frontmatter as written. Raises OSError,
    or ValueError for a file that is none: no readable frontmatter, name or description."""
    meta, body = _yaml_file(path)
    name = _text(meta.get("name"))
    if not _plain(name) or not meta.get("description"):
        raise RoleFileError(f"{path}: a Claude Code subagent has a name and a description")
    if name in LEADS:
        raise RoleFileError(
            f"{path}: a subagent cannot be the role '{name}', which runs agents: rename it"
        )
    written = dict(meta)
    if meta.get("model", "inherit") != "inherit" or meta.get("effort"):
        meta.setdefault("provider", "claude")  # whose model and effort they are
    return _from_yaml(name, meta, body, path, from_project=True), written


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
    return _role(name, values, body, str(path), from_project=True)


def _text(value: object) -> str:
    """A YAML or TOML value as the text a role file would hold, on one line: a task's copy of
    the role is written as `key: value` lines (task_workflow.render)."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, list):
        return ", ".join(_text(item) for item in value)
    return "" if value is None else " ".join(str(value).split())


def _packaged_root():
    return resources.files("agentd") / "roles"


def _packaged() -> dict[str, str]:
    return {
        entry.name.removesuffix(".md"): entry.read_text(encoding="utf-8")
        for entry in _packaged_root().iterdir()
        if entry.name.endswith(".md")
    }


def _project_dirs(project_path: str | Path | None) -> list[Path]:
    root = Path(project_path) if project_path else None
    return [root / ".agents" / "roles", root / ".orch" / "roles"] if root else []


def _home_dirs() -> list[Path]:
    return [config.agents_home() / "roles", config.user_roles_dir()]


def _lines_file(name: str, path: Path) -> Role:
    """The role of a file with `key: value` lines. Raises RoleFileError."""
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        raise RoleFileError(f"{path}: cannot read: {exc}") from None
    return _parse(name, text, str(path))


def in_lines(path: Path) -> bool:
    """Whether a role file's frontmatter has `key: value` lines, not YAML: one of the older
    `.orch/roles/` and `$ORCH_HOME/roles/`."""
    return path.parent.parent.name == ".orch" or path.parent == config.user_roles_dir()


def from_text(name: str, text: str, path: Path, *, from_project: bool) -> Role:
    """The role a role folder's file `path` would give if it held `text`. Raises
    RoleFileError."""
    if in_lines(path):
        role = _parse(name, text, str(path))
        role.from_project = from_project
        return role
    try:
        meta, body = skills.split(text)
    except ValueError as exc:
        raise RoleFileError(f"{path}: {exc}") from None
    return _from_yaml(name, meta, body, path, from_project=from_project)


def _role_file(name: str, directory: Path, *, from_project: bool) -> Role | None:
    """The role `name` of a role folder; None without its file. Raises RoleFileError."""
    path = directory / f"{name}.md"
    if not path.is_file():
        return None
    if in_lines(path):
        role = _lines_file(name, path)
        role.from_project = from_project
        return role
    try:
        meta, body = _yaml_file(path)
    except (OSError, ValueError) as exc:
        reason = str(exc).replace(skills.SKILL_FILE, "a role file")
        raise RoleFileError(f"{path}: {reason}") from None
    if (own := _text(meta.get("name"))) and own != name:
        raise RoleFileError(f"{path}: its `name` is {own!r}, not the file's: rename one of them")
    return _from_yaml(name, meta, body, path, from_project=from_project)


def output_schema(role: Role, project_path: str | Path | None = None) -> dict | None:
    """The role's default output schema, or None for free text. Raises SchemaError."""
    if role.output_schema is None:
        return None
    filename = role.output_schema
    where = f"role '{role.name}' ({role.source}): output_schema `{filename}`"
    if Path(filename).name != filename:
        raise SchemaError(f"{where} must be a file name next to the role file, not a path")
    folders = [*_project_dirs(project_path), *_home_dirs()]
    found = [path for folder in folders if (path := folder / filename).is_file()]
    entry = found[0] if found else _packaged_root() / filename
    if not entry.is_file():
        raise SchemaError(f"{where} not found in a role folder or the package")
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
    unknown one, RoleFileError for a file that cannot be used."""
    packaged = _packaged()
    if not _plain(name):
        raise KeyError(f"unknown role '{name}' (available: {', '.join(sorted(packaged))})")
    if task_dir and (path := task_dir / f"{name}.md").is_file():
        role = _lines_file(name, path)
        role.made = name.startswith(MADE)
        return role
    if role := (own(name, project_path) if project_path else None) or own(name, None):
        return role
    if vendored := _vendored(project_path).get(name):
        return vendored
    if name not in packaged:
        raise KeyError(f"unknown role '{name}' (available: {', '.join(sorted(packaged))})")
    return _parse(name, packaged[name], f"packaged role '{name}'")


def own(name: str, project_path: str | Path | None) -> Role | None:
    """The role `name` of the project itself, or without one of the owner's folders; None when
    there is none. Raises RoleFileError for a file that cannot be used."""
    if not project_path:
        found = (_role_file(name, folder, from_project=False) for folder in _home_dirs())
        return next(filter(None, found), None)
    for directory in _project_dirs(project_path):
        if role := _role_file(name, directory, from_project=True):
            return role
    return _claude_agents(project_path).get(name)


def in_folder(path: Path, project_path: str | Path | None) -> bool:
    """Whether the file is one of a role folder: the project's, or without one the owner's."""
    return path.parent in (_project_dirs(project_path) if project_path else _home_dirs())


def folder(project_path: str | Path | None) -> Path:
    """Where new roles go: the project's `.agents/roles/`, or without one the owner's."""
    return (Path(project_path) / ".agents" if project_path else config.agents_home()) / "roles"


def is_vendored(role: Role) -> bool:
    return role.from_project and "/".join(VENDOR) in Path(role.source).as_posix()


def schema_file(role: Role, project_path: str | Path | None) -> Path | None:
    """The role's output schema when it is a file of a role folder, not a packaged one."""
    name = role.output_schema
    if name is None or Path(name).name != name:
        return None
    folders = [*_project_dirs(project_path), *_home_dirs()]
    return next((path for each in folders if (path := each / name).is_file()), None)


def available(project_path: str | Path | None = None) -> list[Role]:
    """Every role an agent can start with. One whose file cannot be used is left out; loading
    it says why."""
    return scan(project_path)[0]


def scan(project_path: str | Path | None = None) -> tuple[list[Role], list[str]]:
    """The roles `available` gives, and why each other one cannot be used."""
    names = set(_packaged()) | set(_vendored(project_path)) | set(_claude_agents(project_path))
    for directory in (*_project_dirs(project_path), *_home_dirs()):
        if directory.is_dir():
            names.update(path.stem for path in directory.glob("*.md") if path.is_file())
    found, problems = [], []
    for name in sorted(names):
        try:
            found.append(load(name, project_path))
        except RoleFileError as exc:
            problems.append(str(exc))
    return found, problems
