"""The demo's `.agents/` and `.knowledge/`: OpenTicker's own workflow and roles (screens 12 to 14),
its memory (screen 19) and its local issues (screens 17 and 18), and the user's own workflow
in their agents home. The built-in workflows and roles are the service's own.
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta
from pathlib import Path

from .repo import write

SPEC_BUILD_APPROVE = """\
name: spec-build-approve
description: >-
  A spec writer, a builder that runs workers and checks them, and a separate approver that
  merges or asks you.
roles:
  lead: {model: opus, effort: high}
  spec-writer: {model: opus, effort: high}
  builder: {model: opus, effort: high}
team: {max_subagents: 4, hard_slice_worker: false, worktrees: shared}
gates: {questions: wait}
finish: {commits: lead, curator: true}
steps:
  - id: spec
    agent:
      role: spec-writer
      instructions: Write spec.md with its acceptance criteria. Change nothing yet.
    output: spec.md
  - id: approve-spec
    gate: {show: spec.md, ask: "Approve the spec?"}
  - id: build
    agent:
      role: builder
      instructions: Build the approved spec with your workers, and check each slice.
      sub_agents: {from: roles_and_own, roles: [frontend, backend], max_at_once: 4}
  - id: approve
    agent:
      role: approver
      instructions: Check the diff against the spec and the rules.
      read_only: true
    results: [approved, changes_needed]
    loop: {back_to: build, until: {step: approve, result: approved}, max_rounds: 2}
end:
  action: merge
  when: [{step: approve, result: approved}, checks_pass, no_new_dependencies]
  otherwise: ask
"""

ROLES = {
    "frontend": (
        "UI in packages/ui and packages/core",
        "sonnet",
        "Use the components in packages/ui before writing new ones. Every animation honours "
        "Reduce Motion. Run pnpm vitest for the files you touch and attach a Preview "
        "screenshot to your report. Never edit src-tauri/.",
    ),
    "backend": (
        "Rust services in src-tauri",
        "sonnet",
        "Keep the Tauri commands in src-tauri/src/cmd/.",
    ),
    "approver": ("Read-only review against rules", "opus", "Review the diff against the rules."),
}


# What else the roles' files set, by role.
MORE = {
    "frontend": "advisor: opus\neffort: medium\nowns: [packages/ui/**, packages/core/src/**]\n"
    "tools: [Read, Edit, Bash]\nskills: [preview-check, a11y-review]\n",
    "backend": "owns: [src-tauri/**]\n",
    "approver": "tools: [Bash, Read, Glob, Grep]\n",
}


def role(name: str) -> str:
    description, model, body = ROLES[name]
    return f"---\ndescription: {description}\nprogram: claude\nmodel: {model}\n{MORE[name]}---\n{body}\n"


# Memory entries: (location, topic, id, title, type, source, origin, days ago, body).
MEMORY = [
    (
        ".knowledge/learned",
        "package-manager",
        "use-pnpm",
        "Use pnpm, never npm",
        "feedback",
        "no, use pnpm here\nstop running npm install\npnpm please",
        "owner, corrected 3 times",
        0,
        "This repo is a pnpm workspace. Install, run and add packages with pnpm. npm writes a "
        "package-lock.json that breaks the lockfile check.",
    ),
    (
        ".agents/memory",
        "decisions",
        "prices-are-strings",
        "Prices are strings end to end",
        "decision",
        "keep the decimals",
        "lead, task number-roll",
        0,
        "Keeps decimals exact across Rust and TS.",
    ),
    (
        ".knowledge/learned",
        "comments",
        "no-restating-comments",
        "Don't add comments that restate the code",
        "feedback",
        "these comments say nothing",
        "owner, task team-logos",
        3,
        "You removed them twice and said so once.",
    ),
    (
        ".agents/memory",
        "gotchas",
        "espn-429",
        "ESPN returns 429 under load at kickoff",
        "gotcha",
        "429 at kickoff",
        "worker, task espn-fix",
        0,
        "Back off up to 3 times; see retry.ts.",
    ),
    (
        ".agents/memory",
        "code-map",
        "tauri-commands",
        "Tauri commands live in src-tauri/src/cmd/",
        "map",
        "one file per command group",
        "curator",
        7,
        "One file per command group.",
    ),
    (
        ".agents/memory",
        "decisions",
        "reduce-motion-fade",
        "Reduce Motion: 120 ms fade",
        "decision",
        "fade instead of roll",
        "lead, task number-roll",
        0,
        "Under Reduce Motion the roll fades in 120 ms instead of moving.",
    ),
]


def entry(id_: str, title: str, type_: str, source: str, origin: str, day: str, body: str) -> str:
    return (
        f"## {id_}: {title}\n- type: {type_}\n- scope: project\n- source: {json.dumps(source)}\n"
        f"- origin: {origin}\n- created: {day}\n- last_validated: {day}\n- status: active\n\n"
        f"{body}\n\n"
    )


# Local issues: (number, slug, title, status, labels, days ago).
ISSUES = [
    (12, "darker-theme", "Try a darker ticker theme", "Backlog", ["design"], 6),
    (13, "market-hours", "Show market hours in the tooltip", "Ready", [], 4),
    (14, "sound-on-goal", "A sound when a score changes", "Backlog", [], 9),
]


def project(now: datetime) -> dict[str, str]:
    """OpenTicker's `.agents/` and `.knowledge/`, committed as the repo's own."""
    tree = {
        ".agents/config.yaml": "workflow: default\n",
        ".agents/workflows/spec-build-approve.yaml": SPEC_BUILD_APPROVE,
        **{f".agents/roles/{name}.md": role(name) for name in ROLES},
    }
    topics: dict[str, str] = {}
    for where, topic, id_, title, type_, source, origin, ago, body in MEMORY:
        day = (now - timedelta(days=ago)).date().isoformat()
        key = f"{where}/{topic}.md"
        topics[key] = topics.get(key, f"# {topic.replace('-', ' ').capitalize()}\n\n") + entry(
            id_, title, type_, source, origin, day, body
        )
    tree |= topics
    for number, slug, title, status, labels, ago in ISSUES:
        stamp = (now - timedelta(days=ago)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
        # T-12 is the fourth of the design's list (screen 17; forge.py CHANGED has the others).
        updated = (now - timedelta(hours=4)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
        tree[f".agents/issues/T-{number}-{slug}.md"] = (
            f"---\ntitle: {title}\nstatus: {status}\nlabels: [{', '.join(labels)}]\n"
            f"created: {stamp}\nupdated: {updated if number == 12 else stamp}\n---\n{title}.\n"
        )
    return tree


LOOP_UNTIL_GREEN = """\
name: loop-until-green
description: >-
  One agent repeats the same prompt with a fresh context until the tests pass or 8 rounds are
  used.
roles:
  lead: {model: sonnet, effort: high}
  worker: {model: sonnet}
team: {max_subagents: 1, hard_slice_worker: false, worktrees: shared}
gates: {questions: wait}
finish: {commits: lead, curator: false}
steps:
  - id: build
    agent:
      role: lead
      instructions: Make the tests pass. Fix the cause, not the test.
  - id: test
    agent:
      role: test-runner
      instructions: Run the whole test suite and write what fails.
    output: tests.md
    loop: {back_to: build, until: checks_pass, max_rounds: 8}
end:
  action: none
"""


def user(agents_home: Path) -> None:
    """The user's agents home (ORCH_AGENTS_HOME): one workflow of their own, nothing else."""
    write(agents_home, {"workflows/loop-until-green.yaml": LOOP_UNTIL_GREEN})
