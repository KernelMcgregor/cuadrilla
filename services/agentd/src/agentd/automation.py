"""Automation profiles (ADR 0026): how much agents do without the owner, per project.

A profile is a preset (Hands-on, Review, Autopilot) and the dials changed from it. It decides
when agents start and what happens around them; a workflow decides how they work, *done means*
when a step is finished, and skills are followed, not enforced.

It is kept only here, in the `automation_profiles` table, never in the repository: what the
owner chose at three levels, each over the one before: their defaults, a project's profile, a
chat's. A level holds only what was chosen there. Its preset sets every dial anew, over the
levels before it too; its dials come on top. With nothing chosen anywhere it is Review.

`resolve` gives each dial's effective value and where it comes from. On top of the owner's
levels come the skills that set a dial (skills win, visibly), then overnight mode. Neither
they nor a chat can add a branch to merge into. What a skill sets is a conflict only where the
owner's levels say otherwise; "Profile wins", kept per project, dial and skill in
`skill_overrules`, gives that dial back to the owner. Whoever acts on a dial reads it once, as a
step (or, outside a workflow with steps, a turn) starts, so a change applies from the next one.
"""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterable, Set
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from typing import Any

from . import git, overnight, permissions, record, skill_lines
from .skill_lines import SkillDial
from .store import Store

HANDS_ON, REVIEW, AUTOPILOT, CUSTOM = "hands-on", "review", "autopilot", "custom"
# Where an effective value comes from. DEFAULTS: a dial the owner changed in their defaults.
PRESET, DEFAULTS, PROJECT, CHAT, SKILL, OVERNIGHT = (
    "preset",
    "defaults",
    "project",
    "chat",
    "skill",
    "overnight",
)

PERMISSIONS, PLAN_FIRST, PREVIEW = "permissions", "plan_first", "preview_autostart"
COMMIT, PUSH, PULL_REQUEST, MERGE = "commit", "push", "pull_request", "merge"
DONE_MEANS, TRIES = "done_means", "tries"
LAND = "land"  # how the work lands: the way the Land menu starts on, and cuadrilla's own
# Beside the dials: they make no profile Custom, and picking a preset leaves them as they are.
MERGE_BRANCHES = "merge_branches"
PLAN_DIAGRAMS = "plan_diagrams"  # whether a lead with Diagrams on draws its plan (diagram_lines.py)
EVERY_TIME, LARGE_TASKS, NEVER = "always", "large", "never"
DIAGRAMS_WHEN = (EVERY_TIME, LARGE_TASKS, NEVER)

# The dials with one value of a few, each value with its words for a line in a chat.
CHOICES: dict[str, dict[Any, str]] = {
    PERMISSIONS: {
        permissions.EDIT: "read and edit files",
        permissions.SAFE_COMMANDS: "edit files and run safe commands",
        permissions.ALL_BUT_DENIED: "everything but the deny list",
    },
    PLAN_FIRST: {"always": "always, and wait for you", "large": "for large tasks", "no": "no"},
    PREVIEW: {True: "starts by itself", False: "starts when asked"},
    COMMIT: {"you": "you", "step": "the agent, each step"},
    PUSH: {"pr": "when the pull request opens", "commit": "every commit"},
    PULL_REQUEST: {
        "you": "you open it",
        "draft": "a draft when done",
        "ready": "ready when the checks pass",
    },
    MERGE: {
        "never": "never by itself",
        "listed": "into the listed branches when the checks and the review pass",
    },
    LAND: {"pull_request": "with a pull request", "merge": "merged into the base directly"},
}
# The checks of `done_means`, in the order they are kept in.
CHECKS = {
    "tests": "tests",
    "lint": "lint",
    "types": "type check",
    "build": "build",
    "review": "a review agent",
    "preview": "the Preview without errors",
    "owner": "your OK",
}
TRIES_MAX = 10
NAMES = {HANDS_ON: "Hands-on", REVIEW: "Review", AUTOPILOT: "Autopilot", CUSTOM: "Custom"}
LABELS = {
    PERMISSIONS: "agents may, without asking",
    PLAN_FIRST: "plan first",
    PREVIEW: "Preview",
    COMMIT: "commit",
    PUSH: "push",
    PULL_REQUEST: "pull request",
    MERGE: "merge",
    LAND: "how work lands",
    DONE_MEANS: "done means",
    TRIES: "tries",
}
DIALS = tuple(LABELS)

PRESETS: dict[str, dict[str, Any]] = {
    HANDS_ON: {
        PERMISSIONS: permissions.EDIT,
        PLAN_FIRST: "always",
        PREVIEW: True,
        COMMIT: "you",
        PUSH: "pr",
        PULL_REQUEST: "you",
        MERGE: "never",
        LAND: "pull_request",
        DONE_MEANS: ["owner"],
        TRIES: 1,
    },
    REVIEW: {
        PERMISSIONS: permissions.SAFE_COMMANDS,
        PLAN_FIRST: "large",
        PREVIEW: False,
        COMMIT: "step",
        PUSH: "pr",
        PULL_REQUEST: "draft",
        MERGE: "never",
        LAND: "pull_request",
        DONE_MEANS: ["tests", "lint", "review"],
        TRIES: 3,
    },
    AUTOPILOT: {
        PERMISSIONS: permissions.ALL_BUT_DENIED,
        PLAN_FIRST: "no",
        PREVIEW: False,
        COMMIT: "step",
        PUSH: "commit",
        PULL_REQUEST: "ready",
        MERGE: "listed",
        LAND: "pull_request",
        DONE_MEANS: ["tests", "lint", "build", "review"],
        TRIES: 5,
    },
}
# What a skill may set: its Git steps and permission changes. Never the branches to merge into.
SKILL_DIALS = (PERMISSIONS, COMMIT, PUSH, PULL_REQUEST, MERGE)
MATTERS = {  # what each is about, as an agent is told
    PERMISSIONS: "running commands without asking",
    COMMIT: "who commits",
    PUSH: "when to push",
    PULL_REQUEST: "who opens the pull request",
    MERGE: "merging",
}
KEEP: Any = object()  # `change`: leave this as it is


def check_preset(value: Any) -> str:
    """A preset the owner may pick. Raises ValueError."""
    if not isinstance(value, str) or value not in PRESETS:
        raise ValueError(f"preset must be one of: {', '.join(PRESETS)}")
    return value


def check_dial(name: str, value: Any) -> Any:
    """A dial's value to store. Raises ValueError."""
    if name not in LABELS:
        raise ValueError(f"unknown dial '{name}' (use: {', '.join(DIALS)})")
    if name == TRIES:
        if type(value) is not int or not 1 <= value <= TRIES_MAX:
            raise ValueError(f"{TRIES} must be a whole number from 1 to {TRIES_MAX}")
        return value
    if name == DONE_MEANS:
        # Empty would make "when the checks pass" true of any work.
        if (
            not isinstance(value, list)
            or not value
            or not all(isinstance(each, str) and each in CHECKS for each in value)
        ):
            raise ValueError(f"{DONE_MEANS} must be a list of at least one of: {', '.join(CHECKS)}")
        return [check for check in CHECKS if check in value]
    if name == PREVIEW:
        if not isinstance(value, bool):
            raise ValueError(f"{PREVIEW} must be true or false")
        return value
    if not isinstance(value, str) or value not in CHOICES[name]:
        raise ValueError(f"{name} must be one of: {', '.join(CHOICES[name])}")
    return value


def check_branches(value: Any) -> list[str]:
    """The branches cuadrilla may merge into, by name. Raises ValueError."""
    if not isinstance(value, list) or not all(git.valid_branch(each) for each in value):
        raise ValueError(f"{MERGE_BRANCHES} must be a list of branch names, without patterns")
    return list(dict.fromkeys(value))


def check_plan_diagrams(value: Any) -> str:
    """When the lead draws its plan. Raises ValueError."""
    if not isinstance(value, str) or value not in DIAGRAMS_WHEN:
        raise ValueError(f"{PLAN_DIAGRAMS} must be one of: {', '.join(DIAGRAMS_WHEN)}")
    return value


@dataclass(frozen=True)
class Level:
    """What the owner chose at one level; None: nothing, the level before it holds."""

    preset: str | None = None
    dials: dict[str, Any] = field(default_factory=dict)
    merge_branches: list[str] | None = None
    plan_diagrams: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "preset": self.preset,
            "dials": self.dials,
            MERGE_BRANCHES: self.merge_branches,
            PLAN_DIAGRAMS: self.plan_diagrams,
        }


@dataclass(frozen=True)
class Conflict:
    """A skill that says otherwise than the owner's levels. `profile`: the owner's value;
    `profile_wins`: the owner said that it holds here."""

    said: SkillDial
    profile: Any
    profile_wins: bool

    def to_dict(self) -> dict[str, Any]:
        return {
            "dial": self.said.dial,
            "value": self.said.value,
            "profile": self.profile,
            "skill": self.said.skill,
            "file": self.said.file,
            "line": self.said.line,
            "profile_wins": self.profile_wins,
        }


@dataclass(frozen=True)
class Profile:
    """The effective profile. `preset`: what the owner's levels come to, CUSTOM once a dial
    differs from `based_on`; what a skill or overnight mode sets does not count for it.
    `dials`: {dial: {value, source}}, with `skill`, its name, when the source is SKILL."""

    preset: str
    based_on: str
    dials: dict[str, dict[str, Any]]
    merge_branches: dict[str, Any]
    plan_diagrams: dict[str, Any]
    conflicts: tuple[Conflict, ...] = ()

    def value(self, dial: str) -> Any:
        return self.dials[dial]["value"]

    def kept(self) -> dict[str, Any]:
        """The values alone, as JSON keeps them for the step that starts now."""
        return {
            **{name: each["value"] for name, each in self.dials.items()},
            MERGE_BRANCHES: self.merge_branches["value"],
        }

    def to_dict(self) -> dict[str, Any]:
        return {
            "preset": self.preset,
            "based_on": self.based_on,
            "dials": self.dials,
            MERGE_BRANCHES: self.merge_branches,
            PLAN_DIAGRAMS: self.plan_diagrams,
            "conflicts": [each.to_dict() for each in self.conflicts],
        }


def _level(row: sqlite3.Row | None) -> Level:
    """A stored level. What this version cannot read (a newer one wrote it) counts as
    Hands-on's value, so that it never lets agents do more; an unknown dial is left out."""
    if row is None:
        return Level()
    careful = PRESETS[HANDS_ON]
    preset = row["preset"]
    if preset is not None and preset not in PRESETS:
        preset = HANDS_ON
    dials = {}
    for name, value in json.loads(row["dials"]).items():
        if name not in LABELS:
            continue
        try:
            dials[name] = check_dial(name, value)
        except ValueError:
            dials[name] = careful[name]
    branches = None
    if row[MERGE_BRANCHES] is not None:
        try:
            branches = check_branches(json.loads(row[MERGE_BRANCHES]))
        except ValueError:
            branches = []
    drawn = row[PLAN_DIAGRAMS]
    return Level(preset, dials, branches, drawn if drawn in DIAGRAMS_WHEN else None)


def _read(conn: sqlite3.Connection, project: str, chat_id: str) -> Level:
    return _level(
        conn.execute(
            "SELECT preset, dials, merge_branches, plan_diagrams FROM automation_profiles"
            " WHERE project = ? AND chat_id = ?",
            (project, chat_id),
        ).fetchone()
    )


def _levels(
    conn: sqlite3.Connection, project: str | None, chat_id: str | None
) -> list[tuple[str, Level]]:
    """The owner's levels that apply, the weakest first."""
    levels = [(DEFAULTS, _read(conn, "", ""))]
    if project:
        levels.append((PROJECT, _read(conn, project, "")))
        if chat_id:
            levels.append((CHAT, _read(conn, project, chat_id)))
    return levels


def combine(levels: Iterable[tuple[str, Level]]) -> Profile:
    """The profile the owner's levels come to, the weakest given first."""
    based_on = REVIEW
    dials = {name: {"value": value, "source": PRESET} for name, value in PRESETS[REVIEW].items()}
    branches: dict[str, Any] = {"value": [], "source": DEFAULTS}
    drawn: dict[str, Any] = {"value": LARGE_TASKS, "source": DEFAULTS}
    for source, level in levels:
        if level.preset is not None:
            based_on = level.preset
            dials = {
                name: {"value": value, "source": PRESET}
                for name, value in PRESETS[based_on].items()
            }
        for name, value in level.dials.items():
            dials[name] = {"value": value, "source": source}
        if level.merge_branches is not None:
            branches = {"value": level.merge_branches, "source": source}
        if level.plan_diagrams is not None:
            drawn = {"value": level.plan_diagrams, "source": source}
    same = all(dials[name]["value"] == value for name, value in PRESETS[based_on].items())
    return Profile(based_on if same else CUSTOM, based_on, dials, branches, drawn)


def with_skills(
    profile: Profile,
    skills: Iterable[SkillDial],
    overruled: Set[tuple[str, str]] = frozenset(),
) -> Profile:
    """The owner's profile with the dials that skills set otherwise: the first skill to do so has
    the dial, but for those `overruled`, (dial, file). Only SKILL_DIALS; any other is left to the
    owner, as the branches to merge into are."""
    dials = dict(profile.dials)
    conflicts = []
    for each in skills:
        if each.dial not in SKILL_DIALS or each.agrees(profile.value(each.dial)):
            continue
        value = check_dial(each.dial, each.value)
        wins = (each.dial, each.file) in overruled
        conflicts.append(Conflict(each, profile.value(each.dial), wins))
        if not wins and dials[each.dial]["source"] != SKILL:
            dials[each.dial] = {"value": value, "source": SKILL, "skill": each.skill}
    return replace(profile, dials=dials, conflicts=tuple(conflicts))


def skills_of(store: Store, project: str | None) -> list[SkillDial]:
    """What the project's skills say, read from the owner's checkout."""
    found = store.get_project(project) if project else None
    return skill_lines.of_project(found) if found else []


def _overruled(conn: sqlite3.Connection, project: str | None) -> frozenset[tuple[str, str]]:
    rows = conn.execute(
        "SELECT dial, file FROM skill_overrules WHERE project = ?", (project or "",)
    )
    return frozenset((row["dial"], row["file"]) for row in rows)


def overruled(store: Store, project: str) -> frozenset[tuple[str, str]]:
    """Where the owner wins over a skill of the project: (dial, file)."""
    with store.connection() as conn:
        return _overruled(conn, project)


def overrule(store: Store, project: str, dial: str, file: str, wins: bool) -> None:
    """Whether the owner's profile wins over what the skill at `file` says on the dial, in this
    project. Raises ValueError for a skill that says nothing on it."""
    said = {(each.dial, each.file) for each in skills_of(store, project)}
    if wins and (dial, file) not in said:
        raise ValueError(f"no skill at '{file}' says anything on '{dial}'")
    with store.connection() as conn:
        if wins:
            conn.execute(
                "INSERT OR IGNORE INTO skill_overrules (project, dial, file) VALUES (?, ?, ?)",
                (project, dial, file),
            )
        else:
            conn.execute(
                "DELETE FROM skill_overrules WHERE project = ? AND dial = ? AND file = ?",
                (project, dial, file),
            )


def resolve(
    store: Store,
    project: str | None = None,
    chat_id: str | None = None,
    skills: Iterable[SkillDial] | None = None,
    preset: str | None = None,
) -> Profile:
    """The effective profile of the chat, of the project, or of the owner's defaults. `skills`:
    what the project's say, read now when not given. `preset`: what a chat of the project would
    have if it started on it. While overnight mode is on, no plan waits (overnight.py); every
    other dial holds. Raises ValueError for an unknown preset."""
    said = skills_of(store, project) if skills is None else skills
    with store.connection() as conn:
        levels = _levels(conn, project, chat_id)
        overruled = _overruled(conn, project)
    if preset is not None:
        levels.append((CHAT, Level(check_preset(preset))))
    profile = with_skills(combine(levels), said, overruled)
    if overnight.active(store):
        profile.dials[PLAN_FIRST] = {"value": "no", "source": OVERNIGHT}
    return profile


def own(store: Store, project: str | None = None, chat_id: str | None = None) -> Level:
    """What the owner chose at this level alone."""
    with store.connection() as conn:
        return _read(conn, project or "", chat_id or "")


def words(dial: str, value: Any) -> str:
    """A dial's value as the owner reads it."""
    if dial == TRIES:
        return str(value)
    if dial == DONE_MEANS:
        return ", ".join(CHECKS[check] for check in value)
    return CHOICES[dial][value]


def _set_by_skills(profile: Profile) -> str:
    """The dials that skills set, in words; "" for none."""
    return "; ".join(
        f"{LABELS[name]}: {words(name, each['value'])} (`{each['skill']}`)"
        for name, each in profile.dials.items()
        if each["source"] == SKILL
    )


def _line(before: Profile, after: Profile) -> str | None:
    """The line a chat shows for a change of its profile; None when nothing changed."""
    changed = [name for name in DIALS if before.value(name) != after.value(name)]
    if not changed and before.preset == after.preset:
        return None
    text = f"Automation for this chat, from the next step: {NAMES[after.preset]}."
    if after.preset == CUSTOM and changed:
        said = "; ".join(f"{LABELS[name]}: {words(name, after.value(name))}" for name in changed)
        text += f" Changed: {said}."
    return text


def change(
    store: Store,
    project: str | None = None,
    chat_id: str | None = None,
    *,
    preset: Any = KEEP,
    dials: dict[str, Any] | None = None,
    merge_branches: Any = KEEP,
    plan_diagrams: Any = KEEP,
) -> None:
    """Change one level. `preset`: a preset, which takes back the dials changed at this level;
    None: also the preset, so that the level before it holds. `dials`: {dial: value}, on top;
    None takes one back. `merge_branches`: None takes the list back; not for a chat.
    `plan_diagrams`: one of DIAGRAMS_WHEN; None takes it back. A chat
    shows a line when what applies in it changed. Raises ValueError, with nothing changed."""
    if preset is not KEEP and preset is not None:
        check_preset(preset)
    given = {
        name: None if value is None and name in LABELS else check_dial(name, value)
        for name, value in (dials or {}).items()
    }
    if merge_branches is not KEEP:
        if chat_id:
            raise ValueError("the branches to merge into are the project's, not a chat's")
        if merge_branches is not None:
            merge_branches = check_branches(merge_branches)
    if plan_diagrams is not KEEP and plan_diagrams is not None:
        check_plan_diagrams(plan_diagrams)
    skills = skills_of(store, project) if chat_id else []
    with store.transaction() as conn:
        before = combine(_levels(conn, project, chat_id))
        old = _read(conn, project or "", chat_id or "")
        chosen = old.preset if preset is KEEP else preset
        kept = {**(old.dials if preset is KEEP else {}), **given}
        usual = PRESETS[chosen] if chosen else {}
        kept = {
            name: value
            for name, value in kept.items()
            if value is not None and usual.get(name) != value
        }
        branches = old.merge_branches if merge_branches is KEEP else merge_branches
        drawn = old.plan_diagrams if plan_diagrams is KEEP else plan_diagrams
        _write(conn, project or "", chat_id or "", Level(chosen, kept, branches, drawn))
        if chat_id:
            after = combine(_levels(conn, project, chat_id))
            if line := _line(before, after):
                said = _set_by_skills(with_skills(after, skills, _overruled(conn, project)))
                record.chat_note(conn, chat_id, f"{line} Set by skill: {said}." if said else line)


def start(store: Store, project: str, chat_id: str, preset: str) -> None:
    """The preset a new chat starts with, for it alone, before its first turn. Nothing changed in
    the chat, so it shows no line but for what a skill sets over it. Raises ValueError."""
    skills = skills_of(store, project)
    with store.transaction() as conn:
        _write(conn, project, chat_id, Level(check_preset(preset)))
        profile = combine(_levels(conn, project, chat_id))
        if said := _set_by_skills(with_skills(profile, skills, _overruled(conn, project))):
            record.chat_note(
                conn, chat_id, f"Automation for this chat: {NAMES[preset]}. Set by skill: {said}."
            )


def _write(conn: sqlite3.Connection, project: str, chat_id: str, level: Level) -> None:
    if level == Level():
        conn.execute(
            "DELETE FROM automation_profiles WHERE project = ? AND chat_id = ?",
            (project, chat_id),
        )
        return
    branches = None if level.merge_branches is None else json.dumps(level.merge_branches)
    conn.execute(
        "INSERT INTO automation_profiles (project, chat_id, preset, dials, merge_branches,"
        " plan_diagrams, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
        " ON CONFLICT(project, chat_id) DO UPDATE SET preset = excluded.preset,"
        " dials = excluded.dials, merge_branches = excluded.merge_branches,"
        " plan_diagrams = excluded.plan_diagrams,"
        " updated_at = excluded.updated_at",
        (
            project,
            chat_id,
            level.preset,
            json.dumps(level.dials),
            branches,
            level.plan_diagrams,
            datetime.now(UTC).isoformat(timespec="seconds"),
        ),
    )
