"""What shapes the agents of a project, read from the disk on each call: the skills,
instruction files, hooks and MCP servers that each harness reads (harness_files.py) in the
project, in each repository of its folder, in the user's folders and in Claude Code's plugins,
and the harnesses' built-in tools (docs/configuration.md#what-shapes-a-projects-agents).

Unlike the skill registry (skills.py), which holds the skills cuadrilla routes, this lists what
the CLIs find on their own, with their looser rules: a skill needs no name.

An MCP server's or a hook's values may be secrets, and the files are the user's own: of a
server only its command or its URL's host, and the names of its variables and headers, are
told; its arguments are left out. A hook's command is told, as it is what the hook does: like
every text, without the tokens of known formats (redact.py), and cut when it is long.

A file that cannot be read is a problem, {file, reason}, and hides nothing else.
"""

from __future__ import annotations

import json
import math
import os
import re
import tomllib
from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from . import harness_files as facts
from . import providers, skills
from .mcp import HTTP, STDIO
from .providers.base import brief
from .redact import redact

Row = dict[str, Any]
SKIPPED = "node_modules"
# A string of JSON, kept; else a comment or a comma before a closing bracket, dropped.
_COMMENT = re.compile(r'("(?:\\.|[^"\\])*")|//[^\n]*|/\*.*?\*/', re.DOTALL)
_COMMA = re.compile(r'("(?:\\.|[^"\\])*")|,(?=\s*[}\]])')


def read(project: Path, repositories: Iterable[Path] = ()) -> dict[str, Any]:
    """The listing of the project's folder and of the repositories in it, without what only
    the database knows (core/inventory.py): {harnesses, skills, instructions, hooks,
    mcp_servers, tools, warnings, problems}."""
    return _Reader(Path(project), [Path(path) for path in repositories]).read()


def repo_skills(project: Path, repositories: Iterable[Path] = ()) -> list[Row]:
    """The skills of the project's folder and the repositories in it alone, as `read` lists them."""
    found, _ = _Reader(Path(project), [Path(path) for path in repositories]).skills([])
    return [row for row in found if row["source"]["kind"] == "repo"]


def harnesses() -> list[Row]:
    """Each harness as the rows name it; `all_tools`: whether its built-in tools are all known."""
    rows = [
        {"id": cls.name, "label": cls.label, "all_tools": cls.name not in facts.TOOLS_IN_PART}
        for cls in providers.BUILTIN
    ]
    return [*rows, {"id": facts.COPILOT, "label": facts.COPILOT_LABEL, "all_tools": False}]


def tools() -> list[Row]:
    return [
        {"harness": harness, "name": name, "description": description}
        for harness, named in facts.TOOLS.items()
        for name, description in named.items()
    ]


@dataclass
class _Place:
    """Where files are looked for: a repository (or the project's folder), or the user's."""

    root: Path | None  # None: the user's folders
    source: Row


@dataclass
class _Plugin:
    id: str
    root: Path
    manifest: Mapping[str, Any]

    @property
    def name(self) -> str:
        named = self.manifest.get("name")
        return named if isinstance(named, str) and named else self.id.partition("@")[0]

    @property
    def source(self) -> Row:
        return {"kind": "plugin", "plugin": self.id}

    def holds(self, path: Path) -> bool:
        return path.resolve().is_relative_to(self.root.resolve())


@dataclass
class _Reader:
    project: Path
    repositories: list[Path]
    problems: dict[str, str] = field(default_factory=dict)
    _data: dict[Path, Mapping[str, Any]] = field(default_factory=dict)

    def __post_init__(self) -> None:
        self.homes = facts.homes()
        roots = list(dict.fromkeys([self.project, *self.repositories]))
        self.repos = [_Place(root, {"kind": "repo", "repo": root.name}) for root in roots]
        self.user = _Place(None, {"kind": "user"})
        self.order = [harness["id"] for harness in harnesses()]

    def read(self) -> dict[str, Any]:
        plugins = self.plugins()
        found, warnings = self.skills(plugins)
        return {
            "harnesses": harnesses(),
            "skills": found,
            "instructions": self.instructions(),
            "hooks": self.hooks(plugins),
            "mcp_servers": self.mcp_servers(plugins),
            "tools": tools(),
            "warnings": warnings,
            "problems": [{"file": file, "reason": why} for file, why in self.problems.items()],
        }

    # -- files ------------------------------------------------------------------------------

    def path(self, place: _Place, pattern: str) -> Path:
        if place.root is not None:
            return place.root / pattern
        return Path(pattern.format_map(self.homes))

    def files(self, place: _Place, pattern: str) -> list[Path]:
        """The file at `pattern`, or those it matches."""
        fixed, star, _ = pattern.partition("*")
        if not star:
            path = self.path(place, pattern)
            return [path] if _is_file(path) else []
        folder = fixed.rpartition("/")[0]
        try:
            matches = sorted(self.path(place, folder).glob(pattern[len(folder) + 1 :]))
        except OSError:
            return []
        return [path for path in matches if _is_file(path)]

    def shown(self, path: Path) -> str:
        """A path from the project's folder, or with ~; else the whole of it."""
        if path.is_relative_to(self.project):
            return path.relative_to(self.project).as_posix()
        home = self.homes["home"]
        return f"~/{path.relative_to(home).as_posix()}" if path.is_relative_to(home) else str(path)

    def at(self, path: Path, source: Row, readers: Iterable[str]) -> Row:
        return {
            "source": source,
            "file": self.shown(path),
            "path": str(path),
            "harnesses": self.ordered(readers),
        }

    def ordered(self, readers: Iterable[str]) -> list[str]:
        return sorted(set(readers), key=self.order.index)

    def problem(self, path: Path, why: object) -> None:
        # The first line alone: a YAML error goes on with the text of the file.
        self.problems.setdefault(self.shown(path), brief(str(why).partition("\n")[0]))

    def data(self, path: Path) -> Mapping[str, Any]:
        """A JSON (with comments) or TOML file; empty when there is none or it can't be read."""
        if path not in self._data:
            self._data[path] = self._parsed(path)
        return self._data[path]

    def _parsed(self, path: Path) -> Mapping[str, Any]:
        if not _is_file(path):
            return {}
        try:
            text = path.read_text(encoding="utf-8")
            if path.suffix == ".toml":
                return tomllib.loads(text)
            try:
                data = json.loads(text)
            except ValueError:
                plain = _COMMENT.sub(lambda match: match[1] or " ", text)
                data = json.loads(_COMMA.sub(lambda match: match[1] or "", plain))
        except (OSError, ValueError, RecursionError) as exc:
            self.problem(path, exc)
            return {}
        return _mapping(data)

    # -- Claude Code's settings and plugins ----------------------------------------------------

    def settings(self, root: Path | None) -> list[Mapping[str, Any]]:
        """Claude Code's settings files for `root` (None: the user's alone), the last wins."""
        files = [self.homes["claude"] / "settings.json"]
        if root is not None:
            files += [root / ".claude" / name for name in ("settings.json", "settings.local.json")]
        return [self.data(path) for path in files]

    def hooks_off(self, root: Path | None) -> bool:
        said = [
            each["disableAllHooks"] for each in self.settings(root) if "disableAllHooks" in each
        ]
        return bool(said) and said[-1] is True

    def plugins(self) -> list[_Plugin]:
        """The installed plugins that are on in the project or a repository of its folder."""
        record = self.data(self.homes["claude"] / "plugins" / "installed_plugins.json")
        found = []
        for name, installs in _mapping(record.get("plugins")).items():
            for place in self.repos:
                on: dict[str, Any] = {}
                for each in self.settings(place.root):
                    on |= _mapping(each.get("enabledPlugins"))
                folder = _installed(installs, place.root) if on.get(name) is True else None
                if folder is not None and folder.is_dir():
                    manifest = self.data(folder / ".claude-plugin" / "plugin.json")
                    found.append(_Plugin(name, folder, manifest))
                    break
        return found

    # -- skills -------------------------------------------------------------------------------

    def skills(self, plugins: list[_Plugin]) -> tuple[list[Row], list[Row]]:
        """The skills, one row for a file however many folders lead to it, and the warnings."""
        rows: dict[str, Row] = {}
        owners: dict[str, set[str | None]] = {}  # by name: whose folders it is in
        places = [(place, facts.SKILLS) for place in self.repos] + [(self.user, facts.USER_SKILLS)]
        for place, folders in places:
            for folder in folders:
                root = self.path(place, folder.path)
                for path in _skill_files(root):
                    below = path.relative_to(root).parts[:-1]
                    readers = [
                        reader
                        for reader in folder.readers
                        if len(below) == 1
                        or reader in facts.NESTED
                        or (reader == facts.CLAUDE and below[0] == facts.SYNCED)
                    ]
                    if readers and (row := self.skill(rows, path, place.source, readers)):
                        owners.setdefault(row["name"], set()).add(folder.owner)
        for plugin in plugins:
            for root in self.inside(plugin, "skills", "skills"):
                for path in _skill_files(root):
                    if len(path.relative_to(root).parts) <= 2 and plugin.holds(path):
                        self.skill(rows, path, plugin.source, facts.PLUGIN_READERS, plugin.name)
        return list(rows.values()), _warnings(rows.values(), owners)

    def skill(
        self,
        rows: dict[str, Row],
        path: Path,
        source: Row,
        readers: Iterable[str],
        plugin: str | None = None,
    ) -> Row | None:
        same = os.path.realpath(path)
        if row := rows.get(same):
            row["harnesses"] = self.ordered([*row["harnesses"], *readers])
            if (file := self.shown(path)) not in row["files"]:
                row["files"].append(file)
            return row
        try:
            meta = _plain(skills.split(path.read_text(encoding="utf-8"))[0])
        except (OSError, ValueError, RecursionError) as exc:
            self.problem(path, exc)
            return None
        meta = redact(meta)
        named, about = meta.get("name"), meta.get("description")
        name = named.strip() if isinstance(named, str) and named.strip() else path.parent.name
        at = self.at(path, source, readers)
        rows[same] = {
            "name": f"{plugin}:{name}" if plugin else name,
            "description": " ".join(about.split()) if isinstance(about, str) else "",
            **at,
            "files": [at["file"]],
            "frontmatter": meta,
        }
        return rows[same]

    def inside(self, plugin: _Plugin, key: str, default: str) -> list[Path]:
        """The plugin's `default` path and those its manifest gives under `key`, once each; none
        outside the plugin, by a link either."""
        given = plugin.manifest.get(key)
        named = _texts([given] if isinstance(given, str) else given)
        paths = [plugin.root / each for each in (default, *named)]
        return list({path.resolve(): path for path in paths if plugin.holds(path)}.values())

    # -- instructions --------------------------------------------------------------------------

    def instructions(self) -> list[Row]:
        rows: dict[Path, Row] = {}
        places = [(place, facts.INSTRUCTIONS) for place in self.repos]
        for place, sources in [*places, (self.user, facts.USER_INSTRUCTIONS)]:
            for source in sources:
                for path in self.files(place, source.path):
                    readers = self.instruction_readers(place, source)
                    rows.setdefault(path, self.at(path, place.source, readers))
        return list(rows.values())

    def instruction_readers(self, place: _Place, source: facts.Source) -> set[str]:
        """Who reads the file, given the others beside it: Claude Code takes AGENTS.md only
        without a CLAUDE.md, OpenCode CLAUDE.md only without an AGENTS.md, Codex AGENTS.md
        only without an override, and Gemini CLI the files its settings name."""
        readers = set(source.readers)

        def there(*patterns: str) -> bool:
            return any(self.files(place, pattern) for pattern in patterns)

        if place.root is None:
            if source.path == "{claude}/CLAUDE.md" and there("{opencode}/AGENTS.md"):
                readers.discard(facts.OPENCODE)
            if source.path == "{codex}/AGENTS.md" and self.filled(
                place, "{codex}/AGENTS.override.md"
            ):
                readers.discard(facts.CODEX)
            named = self.gemini_files(None)
        else:
            if source.path == "CLAUDE.md" and there("AGENTS.md"):
                readers.discard(facts.OPENCODE)
            if source.path == "AGENTS.md":
                if there("CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"):
                    readers.discard(facts.CLAUDE)
                if self.filled(place, "AGENTS.override.md"):
                    readers.discard(facts.CODEX)
            named = self.gemini_files(place.root)
        name = source.path.rpartition("/")[2]
        if facts.GEMINI in readers and name not in named:
            readers.discard(facts.GEMINI)
        elif name in named and source.path == name:
            readers.add(facts.GEMINI)
        return readers

    def filled(self, place: _Place, pattern: str) -> bool:
        """Whether the file is there with something in it: Codex passes over an empty one."""
        return any(path.stat().st_size for path in self.files(place, pattern))

    def gemini_files(self, root: Path | None) -> list[str]:
        files = [self.homes["gemini"] / "settings.json"]
        files += [root / ".gemini" / "settings.json"] if root is not None else []
        names = ["GEMINI.md"]
        for path in files:
            given = _mapping(self.data(path).get("context")).get("fileName")
            names = _texts([given] if isinstance(given, str) else given) or names
        return names

    # -- hooks ----------------------------------------------------------------------------------

    def hooks(self, plugins: list[_Plugin]) -> list[Row]:
        rows: list[Row] = []
        seen: set[Path] = set()
        for place, sources in [
            *((place, facts.HOOKS) for place in self.repos),
            (self.user, facts.USER_HOOKS),
        ]:
            for source in sources:
                for path in self.files(place, source.path):
                    if path in seen:  # the project is the home folder
                        continue
                    seen.add(path)
                    at = self.at(path, place.source, source.readers)
                    data = self.data(path)
                    if source.readers == (facts.AGY,):  # a name over each set of events
                        for named in map(_mapping, data.values()):
                            rows += _handlers(named, at, named.get("enabled") is not False)
                    elif facts.CLAUDE in source.readers and self.hooks_off(place.root):
                        rows += _handlers(
                            data.get("hooks"), at | {"harnesses": [facts.CLAUDE]}, False
                        )
                        if others := [each for each in at["harnesses"] if each != facts.CLAUDE]:
                            rows += _handlers(data.get("hooks"), at | {"harnesses": others}, True)
                    else:
                        rows += _handlers(data.get("hooks"), at, True)
        for plugin in plugins:
            on = not self.hooks_off(self.project)
            for path in self.inside(plugin, "hooks", "hooks/hooks.json"):
                at = self.at(path, plugin.source, facts.PLUGIN_READERS)
                rows += _handlers(self.data(path).get("hooks"), at, on)
            manifest = plugin.root / ".claude-plugin" / "plugin.json"
            at = self.at(manifest, plugin.source, facts.PLUGIN_READERS)
            inline = _mapping(plugin.manifest.get("hooks"))
            rows += _handlers(inline.get("hooks", inline), at, on)
        return rows

    # -- MCP servers ---------------------------------------------------------------------------

    def mcp_servers(self, plugins: list[_Plugin]) -> list[Row]:
        rows: list[Row] = []
        seen: set[Path] = set()
        state = self.data(self.path(self.user, facts.CLAUDE_STATE))
        here = [
            _mapping(_mapping(state.get("projects")).get(str(place.root))) for place in self.repos
        ]
        off = {name for own in here for name in _texts(own.get("disabledMcpServers"))}
        for place in self.repos:
            rejected = {
                name
                for each in self.settings(place.root)
                for name in _texts(each.get("disabledMcpjsonServers"))
            }
            for source in facts.MCP:
                for path in self.files(place, source.path):
                    seen.add(path)
                    at = self.at(path, place.source, source.readers)
                    claudes = off | rejected if facts.CLAUDE in source.readers else set()
                    rows += _servers(_named(self.data(path)), at, claudes)
        for source in facts.USER_MCP:
            for path in self.files(self.user, source.path):
                if path in seen:  # the project is the home folder
                    continue
                at = self.at(path, self.user.source, source.readers)
                claudes = off if facts.CLAUDE in source.readers else set()
                rows += _servers(_named(self.data(path)), at, claudes)
        at = self.at(self.path(self.user, facts.CLAUDE_STATE), self.user.source, [facts.CLAUDE])
        for own in here:
            rows += _servers(own.get("mcpServers"), at, off)
        for plugin in plugins:
            for path in self.inside(plugin, "mcpServers", ".mcp.json"):
                at = self.at(path, plugin.source, facts.PLUGIN_READERS)
                data = self.data(path)
                rows += _servers(data.get("mcpServers", data), at, off)
            manifest = plugin.root / ".claude-plugin" / "plugin.json"
            at = self.at(manifest, plugin.source, facts.PLUGIN_READERS)
            rows += _servers(plugin.manifest.get("mcpServers"), at, off)
        return rows


def _warnings(rows: Iterable[Row], owners: Mapping[str, set[str | None]]) -> list[Row]:
    """`same_name`: different skills of one name, and their files. `one_harness`: a skill that is
    only in folders of `harness`, and the harnesses that don't read it (`missing`)."""
    named: dict[str, list[Row]] = {}
    for row in rows:
        named.setdefault(row["name"], []).append(row)
    found: list[Row] = []
    for name, same in named.items():
        files = [row["file"] for row in same]
        if len(same) > 1:
            found.append({"kind": "same_name", "name": name, "files": files})
        whose = owners.get(name, set())
        read = {harness for row in same for harness in row["harnesses"]}
        missing = [cls.name for cls in providers.BUILTIN if cls.name not in read]
        if len(whose) == 1 and (owner := next(iter(whose))) and missing:
            alone = {"kind": "one_harness", "name": name, "files": files}
            found.append(alone | {"harness": owner, "missing": missing})
    return found


def _skill_files(root: Path, depth: int = facts.SKILL_DEPTH) -> Iterator[Path]:
    """Each SKILL.md in the folders below `root`; none below a skill's own folder, nor in a
    hidden one."""
    try:
        names = sorted(os.listdir(root))
    except OSError:
        return
    for name in names:
        folder = root / name
        if name.startswith(".") or name == SKIPPED or not folder.is_dir():
            continue
        if _is_file(path := folder / skills.SKILL_FILE):
            yield path
        elif depth > 1:
            yield from _skill_files(folder, depth - 1)


def _installed(installs: Any, root: Path | None) -> Path | None:
    """Where the plugin is installed for `root`: for that project, else for the user."""
    chosen = None
    for install in map(_mapping, installs if isinstance(installs, list) else []):
        path = install.get("installPath")
        if not isinstance(path, str) or not path:
            continue
        if install.get("projectPath") == str(root):
            return Path(path)
        if install.get("scope") == "user":
            chosen = Path(path)
    return chosen


def _handlers(events: Any, at: Row, on: bool) -> list[Row]:
    """The hooks of {event: [handler, or {matcher, hooks: [handler]}]}."""
    rows = []
    for event, groups in _mapping(events).items():
        for group in map(_mapping, groups if isinstance(groups, list) else []):
            nested = group.get("hooks")
            for handler in map(_mapping, nested if isinstance(nested, list) else [group]):
                texts = (handler.get(key) for key in ("command", "tool", "prompt"))
                runs = next((text for text in texts if isinstance(text, str)), None)
                if runs is None and isinstance(url := handler.get("url"), str):
                    runs = _origin(url)
                if runs is None:
                    continue
                kind, matcher = handler.get("type"), group.get("matcher")
                rows.append(
                    {
                        "event": str(event),
                        "matcher": matcher if isinstance(matcher, str) and matcher else None,
                        "type": kind if isinstance(kind, str) else "command",
                        "runs": brief(runs),
                        "on": on,
                        **at,
                    }
                )
    return rows


def _named(data: Mapping[str, Any]) -> Any:
    """The servers of a harness's file, by name."""
    for key in ("mcpServers", "mcp_servers"):
        if key in data:
            return data[key]
    own = _mapping(data.get("mcp"))  # OpenCode: under `servers`, and before that right here
    return own["servers"] if isinstance(own.get("servers"), dict) else own


def _servers(named: Any, at: Row, off: set[str]) -> list[Row]:
    rows = []
    for name, entry in _mapping(named).items():
        if not isinstance(entry, Mapping):
            continue
        command = entry.get("command")
        if isinstance(command, list):  # OpenCode: with its arguments
            command = next(iter(_texts(command)), None)
        urls = (entry.get(key) for key in ("url", "httpUrl", "serverUrl"))
        url = next((each for each in urls if isinstance(each, str)), None)
        if not isinstance(command, str) and url is None:
            continue
        env = {**_mapping(entry.get("env")), **_mapping(entry.get("environment"))}
        headers = {**_mapping(entry.get("headers")), **_mapping(entry.get("http_headers"))}
        headers |= _mapping(entry.get("env_http_headers"))
        lists = (entry.get(key) for key in ("enabled_tools", "enabledTools", "includeTools"))
        listed = next((each for each in lists if isinstance(each, list)), None)
        turned_off = entry.get("disabled") is True or entry.get("enabled") is False
        rows.append(
            server_row(
                str(name),
                STDIO if isinstance(command, str) else HTTP,
                _program(command) if isinstance(command, str) else _origin(url or ""),
                env=env,
                headers=headers,
                tools=None if listed is None else _texts(listed),
                on=not turned_off and name not in off,
                at=at,
            )
        )
    return rows


def server_row(
    name: str,
    transport: str,
    target: str,
    *,
    env: Iterable[str],
    headers: Iterable[str],
    tools: Sequence[str] | None,
    on: bool,
    at: Row,
) -> Row:
    """An MCP server of the listing. `target`: the command, or the URL's scheme and host; `env`
    and `headers`: names only; `tools`: those its configuration lists, None when not known."""
    return {
        "name": name,
        "transport": transport,
        "target": target,
        "env": sorted(map(str, env)),
        "headers": sorted(map(str, headers)),
        "tools": None if tools is None else list(tools),
        "on": on,
        **at,
    }


def _program(command: str) -> str:
    """The program of a server's command: some hold the whole line, with its variables."""
    if os.path.isabs(command) and _is_file(Path(command)):  # its path may hold spaces
        return command
    return next((word for word in command.split() if "=" not in word), "")


def _origin(url: str) -> str:
    """The URL's scheme, host and port: a path, a query or a login may hold a secret."""
    try:
        parts = urlsplit(url)
        port = f":{parts.port}" if parts.port else ""
        return f"{parts.scheme}://{parts.hostname}{port}" if parts.hostname else ""
    except ValueError:
        return ""


def _is_file(path: Path) -> bool:
    try:
        return path.is_file()
    except OSError:
        return False


def _mapping(value: Any) -> Mapping[str, Any]:
    return value if isinstance(value, Mapping) else {}


def _texts(value: Any) -> list[str]:
    return [each for each in value if isinstance(each, str)] if isinstance(value, list) else []


def _plain(value: Any) -> Any:
    """YAML's values as JSON has them: a date, or a number JSON has not, as text."""
    if isinstance(value, dict):
        return {str(key): _plain(item) for key, item in value.items()}
    if isinstance(value, list | tuple | set):
        return [_plain(item) for item in value]
    if value is None or isinstance(value, str | bool | int):
        return value
    return value if isinstance(value, float) and math.isfinite(value) else str(value)
