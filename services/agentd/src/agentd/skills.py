"""The skill registry: an index of every skill an agent could be given, kept out of every agent's
always-on context, so that skills can be routed per agent (docs/configuration.md#skill-registry).

Sources, in this order (each skill is a folder holding a SKILL.md):
  repo      <project>/.claude/skills/<name>/ and <project>/.agents/skills/<name>/  trust: yours
  user      <Claude user dir>/skills/<name>/ (config.claude_user_dir)               trust: yours
  vendored  <project>/.agents/skills/vendor/<set>/, at any depth                    trust: below

A vendored set may carry vendor.toml: `upstream` (where it came from), `commit` (the pinned
one) and `reviewed` (the names of the skills someone has reviewed, which are `reviewed`). Every
other vendored skill is `unreviewed` and is never routed to an agent automatically. Its
`[claude.<skill>]` tables hold the frontmatter only Claude Code reads, kept out of the set's
SKILL.md files: each skill's `claude_overlay`, merged into its frontmatter for Claude agents
(skill_routing.preload).

A skill that cannot be read (no frontmatter, bad YAML, a missing name or description, a name
that differs from its folder) is left out and reported under `problems`, so one broken skill
does not hide the rest. The registry is written to <project>/.agents/skills/registry.json.
"""

from __future__ import annotations

import json
import math
import tomllib
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

import yaml

from . import config

VERSION = 1
SKILL_FILE = "SKILL.md"
MANIFEST = "vendor.toml"
# The frontmatter fields of the Agent Skills format (agentskills.io); any other key is one only
# some tools read, such as Claude Code's `paths`, `model` or `context`.
STANDARD_KEYS = {"name", "description", "license", "compatibility", "metadata", "allowed-tools"}


@dataclass
class Skill:
    name: str
    description: str
    tags: list[str]
    paths: list[str]  # file globs the skill applies to (Claude Code's `paths`)
    tokens: int  # an estimate of the body's size: characters / 4
    file: str  # relative to the project, or `~/…` under the user folder
    source: dict[str, Any]  # kind: repo, user or vendored; vendored adds set, upstream, commit
    trust: str  # yours, reviewed or unreviewed
    claude_only: list[str]  # frontmatter keys outside the Agent Skills format
    # A vendored skill's [claude.<skill>] table of its set's vendor.toml: Claude-only frontmatter
    claude_overlay: dict[str, Any] = field(default_factory=dict)


@dataclass
class Problem:
    file: str
    reason: str


@dataclass
class Registry:
    skills: list[Skill] = field(default_factory=list)
    problems: list[Problem] = field(default_factory=list)

    def to_json(self) -> dict[str, Any]:
        return {
            "version": VERSION,
            "skills": [asdict(skill) for skill in self.skills],
            "problems": [asdict(problem) for problem in self.problems],
        }


@dataclass
class _Vendor:
    name: str
    upstream: str | None = None
    commit: str | None = None
    reviewed: frozenset[str] = frozenset()
    overlays: dict[str, dict[str, Any]] = field(default_factory=dict)


def scan(project: Path, user_dir: Path | None = None) -> Registry:
    """Every skill of `project`, of the user's skills folder (`user_dir`, default
    <config.claude_user_dir()>/skills) and of the project's vendored sets."""
    project = Path(project)
    user_dir = config.claude_user_dir() / "skills" if user_dir is None else Path(user_dir)
    agents_skills = project / ".agents" / "skills"
    registry = Registry()

    def label(path: Path, root: Path, prefix: str) -> str:
        return prefix + path.relative_to(root).as_posix()

    for root in (project / ".claude" / "skills", agents_skills):
        for path in _skill_files(root, nested=False):
            _add(registry, path, label(path, project, ""), {"kind": "repo"}, "yours")
    for path in _skill_files(user_dir, nested=False):
        _add(registry, path, label(path, user_dir, "~/"), {"kind": "user"}, "yours")
    vendor_root = agents_skills / "vendor"
    for set_dir in sorted(_dirs(vendor_root)):
        vendor = _vendor(set_dir, project, registry)
        source = {
            "kind": "vendored",
            "set": vendor.name,
            "upstream": vendor.upstream,
            "commit": vendor.commit,
        }
        files = _skill_files(set_dir, nested=True)
        for path in files:
            trust = "reviewed" if path.parent.name in vendor.reviewed else "unreviewed"
            overlay = vendor.overlays.get(path.parent.name, {})
            _add(registry, path, label(path, project, ""), source, trust, overlay)
        for name in sorted(set(vendor.overlays) - {path.parent.name for path in files}):
            file = label(set_dir / MANIFEST, project, "")
            registry.problems.append(Problem(file, f"[claude.{name}] names no skill of the set"))
    return registry


def scan_folder(root: Path, prefix: str, kind: str) -> Registry:
    """The skills of the folders directly under `root`, of trust `yours`, each `file` being
    `prefix` and its path below `root`, its source `kind`."""
    registry = Registry()
    for path in _skill_files(Path(root), nested=False):
        file = prefix + path.relative_to(root).as_posix()
        _add(registry, path, file, {"kind": kind}, "yours")
    return registry


def write(project: Path, registry: Registry) -> Path:
    """Write the registry to <project>/.agents/skills/registry.json and return its path."""
    path = Path(project) / ".agents" / "skills" / "registry.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(registry.to_json(), indent=2) + "\n", encoding="utf-8")
    return path


def body(path: Path) -> str:
    """The text of a SKILL.md after its frontmatter. Raises ValueError on one that has none."""
    return _frontmatter(path.read_text(encoding="utf-8"))[1].strip()


def frontmatter(path: Path, overlay: dict[str, Any] | None = None) -> dict[str, Any]:
    """The frontmatter of a SKILL.md, with `overlay` (a claude_overlay) merged over it.
    Raises ValueError on one that has none."""
    return _frontmatter(path.read_text(encoding="utf-8"))[0] | (overlay or {})


def _dirs(root: Path) -> list[Path]:
    return [p for p in root.iterdir() if p.is_dir()] if root.is_dir() else []


def _skill_files(root: Path, *, nested: bool) -> list[Path]:
    """The SKILL.md of each skill folder directly under `root` (or at any depth when `nested`),
    leaving out vendor/, whose sets are scanned on their own."""
    if nested:
        return sorted(root.rglob(SKILL_FILE))
    return sorted(
        p / SKILL_FILE for p in _dirs(root) if p.name != "vendor" and (p / SKILL_FILE).is_file()
    )


def _vendor(set_dir: Path, project: Path, registry: Registry) -> _Vendor:
    manifest = set_dir / MANIFEST
    if not manifest.is_file():
        return _Vendor(set_dir.name)
    try:
        data = tomllib.loads(manifest.read_text(encoding="utf-8"))
    except (tomllib.TOMLDecodeError, UnicodeDecodeError) as exc:
        file = manifest.relative_to(project).as_posix()
        registry.problems.append(Problem(file, f"{MANIFEST} is not valid TOML: {exc}"))
        return _Vendor(set_dir.name)
    reviewed = data.get("reviewed")
    file = manifest.relative_to(project).as_posix()
    return _Vendor(
        set_dir.name,
        upstream=_text(data.get("upstream")),
        commit=_text(data.get("commit")),
        reviewed=frozenset(_list(reviewed)),
        overlays=_overlays(data.get("claude", {}), file, registry),
    )


def _overlays(tables: object, file: str, registry: Registry) -> dict[str, dict[str, Any]]:
    """The [claude.<skill>] tables of a vendor.toml. A table may not set a key of the Agent
    Skills format: that one stays in SKILL.md, where every provider reads it."""
    if not isinstance(tables, dict):
        registry.problems.append(Problem(file, "[claude] is not a table"))
        return {}
    overlays = {}
    for name, table in tables.items():
        if not isinstance(table, dict):
            registry.problems.append(Problem(file, f"[claude.{name}] is not a table"))
            continue
        if standard := sorted(key for key in table if key in STANDARD_KEYS):
            reason = f"[claude.{name}] cannot set {', '.join(standard)}: keep it in SKILL.md"
            registry.problems.append(Problem(file, reason))
        overlays[name] = {key: value for key, value in table.items() if key not in STANDARD_KEYS}
    return overlays


def _text(value: object) -> str | None:
    return str(value) if value not in (None, "") else None


def _add(
    registry: Registry,
    path: Path,
    file: str,
    source: dict,
    trust: str,
    overlay: dict[str, Any] | None = None,
) -> None:
    try:
        meta, body = _frontmatter(path.read_text(encoding="utf-8"))
        name, description = _required(meta, path.parent.name)
    except ValueError as exc:
        registry.problems.append(Problem(file, str(exc)))
        return
    metadata = meta.get("metadata") if isinstance(meta.get("metadata"), dict) else {}
    registry.skills.append(
        Skill(
            name=name,
            description=description,
            tags=_list(metadata.get("tags", meta.get("tags"))),
            paths=_list(meta.get("paths")),
            tokens=math.ceil(len(body.strip()) / 4),
            file=file,
            source=dict(source),
            trust=trust,
            claude_only=sorted(str(key) for key in meta if key not in STANDARD_KEYS),
            claude_overlay=dict(overlay or {}),
        )
    )


def _frontmatter(text: str) -> tuple[dict, str]:
    """The YAML frontmatter as a mapping, and the body after it."""
    lines = text.splitlines(keepends=True)
    if not lines or lines[0].strip() != "---":
        raise ValueError("no frontmatter: SKILL.md must start with a --- line")
    end = next((i for i, line in enumerate(lines[1:], 1) if line.strip() == "---"), None)
    if end is None:
        raise ValueError("no frontmatter: no closing --- line")
    try:
        meta = yaml.safe_load("".join(lines[1:end]))
    except yaml.YAMLError as exc:
        raise ValueError(f"frontmatter is not valid YAML: {exc}") from None
    if not isinstance(meta, dict):
        raise ValueError("frontmatter is not a mapping")
    return meta, "".join(lines[end + 1 :])


def _required(meta: dict, folder: str) -> tuple[str, str]:
    name, description = meta.get("name"), meta.get("description")
    if not isinstance(name, str) or not name.strip():
        raise ValueError("missing name")
    if not isinstance(description, str) or not description.strip():
        raise ValueError("missing description")
    if name.strip() != folder:
        raise ValueError(f"name {name.strip()!r} does not match its folder {folder!r}")
    return name.strip(), " ".join(description.split())


def _list(value: object) -> list[str]:
    """A YAML list, or a comma-separated string, as a list of non-empty strings."""
    if isinstance(value, str):
        items: list = value.split(",")
    elif isinstance(value, list):
        items = value
    else:
        return []
    return [str(item).strip() for item in items if str(item).strip()]
