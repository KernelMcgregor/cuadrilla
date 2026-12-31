"""Skill routing: the few skills that fit an agent's slice, out of the skill registry
(skills.py), so that a sub-agent starts with at most LIMIT skills instead of every skill
(docs/configuration.md#skill-routing).

A skill is chosen, in this order and at most LIMIT of them: when its `paths` reach into one
of the agent's owned paths, when it shares a tag with the ones the lead named, when the lead
named it. The chosen skills' full text is preloaded into the agent's system prompt; the
provider hides the others (providers/claude.py). A Claude agent also gets the Claude-only
frontmatter of a vendored skill's overlay (skills.py).

A lead also gets LEAD_SKILLS preloaded on every turn, when it can route them, and hides
nothing for them; one whose turns have a capability of CAPABILITY_SKILLS gets that one's too. The
skills built into agentd (built_in_dir, such as lead-task) are routable for every lead
(with_built_in), below a project's or the user's copy of the same name; workers never get them.
"""

from __future__ import annotations

import fnmatch
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, replace
from importlib import resources
from pathlib import Path, PurePosixPath

import yaml

from . import config, diagrams, skills

LIMIT = 8
BUILT_IN_KIND = "built-in"
BUILT_IN_PREFIX = "<built-in>/"
# Which copy of a skill name an agent gets: Claude Code's order, personal over project.
COPY_ORDER = {"user": 0, "repo": 1, "vendored": 2, BUILT_IN_KIND: 3}
PRELOAD_HEADER = (
    "## Skills\n\n"
    "These skills were chosen for your part of the task, and their full text is below. "
    "Follow them where they apply. Other skills are not available to you."
)
# Superpowers gives using-superpowers to every session through a session hook, which is not
# vendored; cuadrilla gives it to leads only, never to workers (build plan, M2). lead-task is
# built in: how a lead sizes its task and picks its team (issue #46).
LEAD_SKILLS = ("using-superpowers", "lead-task")
# Built in too: how to use a capability, for a lead of a project that has it on.
CAPABILITY_SKILLS = {diagrams.NAME: diagrams.SKILL}
LEAD_HEADER = (
    "## Skills\n\nThese skills are preloaded for every lead, and their full text is below. "
    "Follow them where they apply."
)


@dataclass(frozen=True)
class Routing:
    chosen: list[str]  # in order: by paths, by tags, by the lead's names
    hidden: list[str]  # every other skill name in the registry, sorted
    dropped: list[str]  # matches past LIMIT (also hidden), for the lead to see


def built_in_dir() -> Path:
    """The skills built into agentd: lead_skills/<name>/SKILL.md in the package."""
    return Path(str(resources.files("agentd") / "lead_skills"))


def with_built_in(registry: skills.Registry) -> skills.Registry:
    """`registry` and the built-in skills (a lead's registry). Each one is the last copy of
    its name that `routable` takes."""
    built_in = skills.scan_folder(built_in_dir(), BUILT_IN_PREFIX, BUILT_IN_KIND)
    return replace(
        registry,
        skills=[*registry.skills, *built_in.skills],
        problems=[*registry.problems, *built_in.problems],
    )


def location(skill: skills.Skill, project: Path, user_dir: Path) -> Path:
    """Where a skill's SKILL.md is: under the user folder (`~/`), built in, or in the project."""
    if skill.file.startswith("~/"):
        return user_dir / skill.file[2:]
    if skill.file.startswith(BUILT_IN_PREFIX):
        return built_in_dir() / skill.file.removeprefix(BUILT_IN_PREFIX)
    return project / skill.file


def routable(registry: skills.Registry) -> dict[str, skills.Skill]:
    """One copy of each skill name that may be routed: user over repo over vendored over built
    in, never an unreviewed one."""
    found: dict[str, skills.Skill] = {}
    for skill in registry.skills:
        if skill.trust == "unreviewed":
            continue
        held = found.get(skill.name)
        if held is None or COPY_ORDER[skill.source["kind"]] < COPY_ORDER[held.source["kind"]]:
            found[skill.name] = skill
    return found


def choose(
    registry: skills.Registry,
    owned_paths: Sequence[str] = (),
    tags: Sequence[str] = (),
    names: Sequence[str] = (),
    limit: int = LIMIT,
) -> Routing:
    """The skills for a slice. Raises ValueError on a name the lead chose that no routable
    skill has."""
    candidates = routable(registry)
    for name in names:
        if name not in candidates:
            if any(skill.name == name for skill in registry.skills):
                raise ValueError(f"skill {name!r} is unreviewed and cannot be routed")
            raise ValueError(f"no skill {name!r} in the skill registry")
    ordered = sorted(candidates.values(), key=lambda skill: skill.name)
    wanted_tags = set(tags)
    matches = [
        *(s.name for s in ordered if any(reaches(g, p) for g in s.paths for p in owned_paths)),
        *(s.name for s in ordered if wanted_tags & set(s.tags)),
        *names,
    ]
    matches = list(dict.fromkeys(matches))
    chosen = matches[:limit]
    every = {skill.name for skill in registry.skills}
    return Routing(chosen=chosen, hidden=sorted(every - set(chosen)), dropped=matches[limit:])


def tokens(registry: skills.Registry, names: Iterable[str]) -> int:
    """The estimated size of these skills' text (the copies an agent would get)."""
    candidates = routable(registry)
    return sum(candidates[name].tokens for name in names if name in candidates)


@dataclass(frozen=True)
class Preload:
    text: str  # the system prompt section; "" when no skill could be loaded
    tokens: int  # its skills' estimated size
    names: list[str]  # the skills it holds


def preload(
    project: Path,
    registry: skills.Registry,
    names: Sequence[str],
    user_dir: Path | None = None,
    header: str = PRELOAD_HEADER,
    claude: bool = False,
) -> Preload:
    """The system prompt section holding these skills' full text. A name no longer in the
    registry, or whose file cannot be read, is left out. For a Claude agent (`claude`), a
    vendored skill with a `claude_overlay` comes with its frontmatter, the overlay merged in."""
    user_dir = config.claude_user_dir() / "skills" if user_dir is None else Path(user_dir)
    candidates = routable(registry)
    parts = [header]
    loaded = []
    for name in names:
        skill = candidates.get(name)
        if skill is None:
            continue
        path = location(skill, project, user_dir)
        try:
            body = skills.body(path)
            if claude and skill.claude_overlay:
                front = skills.frontmatter(path, skill.claude_overlay)
                body = f"---\n{_yaml(front)}---\n\n{body}"
        except OSError, ValueError:
            continue
        parts.append(f"### {name}\n\n{body}")
        loaded.append(name)
    text = "\n\n".join(parts) if loaded else ""
    return Preload(text, tokens(registry, loaded), loaded)


def _yaml(front: dict) -> str:
    return yaml.safe_dump(front, sort_keys=False, allow_unicode=True, width=float("inf"))


def reaches(glob: str, owned: str) -> bool:
    """Whether a skill's `paths` glob can match a file in the owned path: the owned file
    itself, or a file below the owned directory."""
    path = PurePosixPath(owned)
    if path.full_match(glob):
        return True
    pattern = PurePosixPath(glob).parts
    for depth, part in enumerate(pattern):
        if part == "**" or depth >= len(path.parts):
            return True
        if not fnmatch.fnmatchcase(path.parts[depth], part):
            return False
    return False
