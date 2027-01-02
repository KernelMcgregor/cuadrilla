"""The chats of each scene, as docs/design/ shows them. Times are minutes before the demo's
moment, 14:24: the lead's 14:02 is 22.

OpenTicker's chats, newest first in the list:
- Working: Number roll for scores (lead, core done, renderer at work; workflow Default, in its
  Build step), Fix ESPN adapter (Spec, build, approve; the approver at work).
- Waiting on you: Interruption queue, its plan ready for review.
- In review: Team logos in the score row (PR #66), Settings: choose followed teams.
- Done: Docs typo in README, How does the renderer pick a font?
- And older chats of the week, archived, for the Usage view's spend.

In the `later` scene Number roll has finished and opened #68: its turns have ended and the
chat is in review (screen 9).
"""

from __future__ import annotations

import json
import shutil
import subprocess
from datetime import timedelta
from pathlib import Path
from typing import Any

from agentd import (
    applied,
    automation,
    connection_access,
    connections,
    copies,
    decisions,
    env_files,
    outside_changes,
    run_commands,
    workflow_picks,
    worktree_setup,
)
from agentd.core import issue_actions, quick_actions
from agentd.core.new_pull import Repo
from agentd.core.quick_plans import Part, Plan, Request

from . import files, repo
from .state import Seed

OPUS, SONNET, GPT = "claude-opus-5-5", "claude-sonnet-5-5", "gpt-5.2"


def openticker(seed: Seed, root: Path, *, later: bool) -> dict[str, tuple[str, str, str]]:
    """Writes OpenTicker's chats; the pull requests open at the scene's moment, for forge.py:
    the chat's key, its head and base commits and its diff."""
    trees = root / ".worktrees"
    number_roll(seed, trees / "number-roll", later=later)
    espn(seed, trees / "espn-fix")
    interruption(seed, trees / "interrupt-queue")
    team_logos(seed, trees / "team-logos")
    followed_teams(seed, root)
    finished(seed, root)
    week(seed, root)
    corrected(seed)
    spent(seed)
    base = repo.git(root, "rev-parse", "origin/main")
    pulls = {}
    for key in ["team-logos", "espn-fix", *(["number-roll"] if later else [])]:
        tree = trees / key
        head = repo.git(tree, "rev-parse", "HEAD")
        diff = repo.git(tree, "diff", "--no-color", f"{base}..{head}") + "\n"
        pulls[key] = (head, base, diff)
    return pulls


def number_roll(seed: Seed, tree: Path, *, later: bool) -> None:
    chat = seed.agent(
        "number-roll",
        "lead",
        "lead",
        "claude",
        OPUS,
        tree,
        23,
        branch="chat/number-roll",
        title="Number roll for scores",
        workflow="default",
    )
    core = seed.agent(
        "number-roll-core",
        "core",
        "worker",
        "claude",
        SONNET,
        tree,
        21,
        parent=chat,
        owned=["src-tauri/src/**", "!src-tauri/src/model/**"],
    )
    renderer = seed.agent(
        "number-roll-renderer",
        "renderer",
        "worker",
        "codex",
        "gpt-5.2",
        tree,
        21,
        parent=chat,
        owned=["packages/core/src/**"],
    )
    ask = "Add a number roll to scores and prices on the ticker. It should respect Reduce Motion."
    first = seed.run(
        chat,
        ask,
        23,
        21,
        result="Split into core and renderer.",
        cost=0.9,
        model=OPUS,
        tokens=21000,
    )
    seed.record(chat, chat, first, 23, "message", "user", ask)
    seed.record(
        chat,
        chat,
        first,
        22,
        "reply",
        chat,
        "This touches two layers, so I'm splitting it. **core** adds a ScoreChanged event with "
        "the old and new values; **renderer** animates it. You approved the plan at 14:02.",
    )
    lead = seed.run(
        chat, "Run the plan.", 21, 0 if later else None, cost=2.3, model=OPUS, tokens=26000
    )
    core_run = seed.run(
        core,
        "Add ScoreChanged with the old and new values.",
        20,
        9,
        result="Done: events.rs and ticker.rs, cargo test passed (48).",
        cost=1.6,
        model=SONNET,
        tokens=52000,
        sender=chat,
    )
    first_renderer = seed.run(
        renderer,
        "Animate ScoreChanged with a NumberRoll.",
        18,
        2,
        model=GPT,
        tokens=30000,
        sender=chat,
    )
    for worker in (core, renderer):
        seed.message(
            chat,
            chat,
            worker,
            lead,
            21,
            "Plan approved. core: add ScoreChanged with old and new values. renderer: animate it. "
            "Agree the event shape before you build.",
        )
    # What a worker's first turn is told: in its conversation, and no message of the team's.
    seed.record(
        chat,
        renderer,
        first_renderer,
        18,
        "team",
        chat,
        "Animate score and price changes in the ticker with a NumberRoll. Listen for ScoreChanged "
        "(contract in .agents/contracts/score.md). Respect Reduce Motion. You own "
        "packages/core/src/** except generated/.",
        recipient=renderer,
        provider="codex",
    )
    seed.message(
        chat,
        core,
        renderer,
        core_run,
        18,
        "Proposing `ScoreChanged { id, old, new, at }`, values as strings so prices keep their decimals.",
        contract=True,
    )
    seed.message(
        chat,
        renderer,
        core,
        first_renderer,
        17,
        "Works for me. I need `kind` too, score or price, to pick the roll's width.",
        contract=True,
    )
    seed.edit(chat, core, core_run, 15, tree, "src-tauri/src/events.rs")
    seed.edit(chat, core, core_run, 10, tree, "src-tauri/src/ticker.rs")
    seed.commands(
        chat,
        core,
        core_run,
        10,
        [
            ("command", "cargo fmt", ""),
            ("command", "cargo clippy", "Finished dev profile in 2.1s"),
            ("test", "cargo test", "test result: ok. 48 passed; 0 failed"),
        ],
    )
    seed.message(
        chat,
        core,
        chat,
        core_run,
        9,
        "Done: events.rs and ticker.rs, cargo test passed (48). Report in .agents/reports/core.md.",
    )
    seed.message(
        chat,
        chat,
        renderer,
        lead,
        8,
        "core is done. Take Ticker.ts next; ping me if the row API gets in the way.",
    )
    # The renderer's turn on the lead's message, just started: the chat's latest activity.
    renderer_run = seed.run(
        renderer,
        "Take Ticker.ts next.",
        0.5,
        0.2 if later else None,
        model=GPT,
        tokens=18000,
        sender=chat,
    )
    seed.edit(
        chat, renderer, first_renderer, 2, tree, "packages/core/src/NumberRoll.ts", provider="codex"
    )
    seed.edit(
        chat,
        renderer,
        renderer_run,
        0.3,
        tree,
        "packages/core/src/Ticker.ts",
        provider="codex",
        done=later,
    )
    if later:
        seed.edit(
            chat,
            renderer,
            renderer_run,
            1,
            tree,
            "packages/core/src/NumberRoll.test.ts",
            provider="codex",
        )
        seed.record(chat, chat, lead, 0, "reply", chat, "Done. PR #68 is open; checks pass.")
    else:
        seed.record(
            chat,
            chat,
            lead,
            0,
            "reply",
            chat,
            "core is done and its tests pass. I review the whole diff once renderer has wired the roll in.",
        )
    seed.checklist(
        chat,
        0,
        [
            ("Split the work: core and renderer", "done"),
            ("Agree the event shape", "done"),
            ("Wait for both workers", "done" if later else "in_progress"),
            ("Review the whole diff", "done" if later else "pending"),
            ("Open the pull request", "done" if later else "pending"),
        ],
    )
    seed.checklist(
        core,
        9,
        [
            ("Add ScoreChanged to events.rs", "done"),
            ("Send it from ticker.rs", "done"),
            ("cargo test", "done"),
        ],
    )
    seed.checklist(
        renderer,
        1,
        [
            ("Read the event contract", "done"),
            ("NumberRoll component", "done"),
            ("Wire it into Ticker.ts", "done" if later else "in_progress"),
            ("Reduce Motion fallback", "done" if later else "pending"),
            ("Tests", "done" if later else "pending"),
        ],
    )
    seed.workflow_run(
        chat,
        "default",
        ask,
        23,
        [
            ("plan", "done", 24),
            ("approve-plan", "done", 23),
            ("build", "done" if later else "running", 21),
        ]
        + ([("review", "done", 1)] if later else []),
        running=not later,
        verdict=(
            "review",
            "no_blockers",
            'the rule "shared animation timing needs a person" matched `motion.ts`.',
        )
        if later
        else None,
    )

    folder = tree / ".agents" / "tasks" / chat
    folder.mkdir(parents=True)
    (folder / "plan.md").write_text(NUMBER_ROLL_PLAN)


NUMBER_ROLL_PLAN = """\
# Plan: number roll for scores and prices

1. core: a ScoreChanged event with the old and new values
2. core: send it from the ticker
3. renderer: a NumberRoll component
4. renderer: wire it into Ticker.ts, with a fade for Reduce Motion
5. Both: tests
"""


def espn(seed: Seed, tree: Path) -> None:
    chat = seed.agent(
        "espn-fix",
        "Builder",
        "lead",
        "claude",
        "opus",
        tree,
        45,
        branch="chat/espn-fix",
        title="Fix ESPN adapter",
        workflow="spec-build-approve",
    )
    spec = seed.agent(
        "espn-fix-spec", "spec", "worker", "claude", "opus", tree, 44,
        parent=chat, purpose="Writes the spec of the fix",
    )  # fmt: skip
    w1 = seed.agent(
        "espn-fix-w1", "w1", "backend", "claude", "sonnet", tree, 40,
        parent=chat, purpose="Parses the new scoreboard shape",
    )  # fmt: skip
    w2 = seed.agent(
        "espn-fix-w2", "w2", "worker", "claude", "sonnet", tree, 40,
        parent=chat, purpose="Retries a request after a 429",
    )  # fmt: skip
    approver = seed.agent(
        "espn-fix-approver", "Approver", "reviewer", "claude", "opus", tree, 6,
        parent=chat, purpose="Checks the diff against the spec and the rules",
    )  # fmt: skip
    ask = "The ESPN adapter breaks on the new scoreboard shape. Fix it and retry on 429s."
    first = seed.run(chat, ask, 45, 40, cost=0.8, model=OPUS, tokens=19000)
    seed.record(chat, chat, first, 45, "message", "user", ask)
    spec_run = seed.run(
        spec, "Write the spec.", 44, 43, cost=0.6, model=OPUS, tokens=15000, sender=chat
    )
    seed.record(
        chat,
        spec,
        spec_run,
        43,
        "reply",
        spec,
        "Spec written: parse the new `events[].competitions` shape, keep the old one working, back off "
        "on 429 up to 3 times.",
    )
    seed.record(
        chat,
        chat,
        first,
        40,
        "notification",
        "system",
        "Builder handed slices to worker 1 (parser) and worker 2 (retry)",
    )
    parsed = "The adapter reads the new `events[].competitions` shape, and the old one as before."
    retried = "A request that gets a 429 waits and tries again, up to 3 times."
    r1 = seed.run(
        w1, "Parse the new shape.", 40, 26,
        result=parsed, cost=0.7, model=SONNET, tokens=22000, sender=chat,
    )  # fmt: skip
    r2 = seed.run(
        w2, "Retry on 429.", 40, 29,
        result=retried, cost=0.5, model=SONNET, tokens=17000, sender=chat,
    )  # fmt: skip
    seed.edit(chat, w1, r1, 26, tree, "src/adapters/espn.ts")
    seed.record(chat, w1, r1, 26, "reply", w1, parsed)
    seed.edit(chat, w2, r2, 29, tree, "src/net/retry.ts")
    seed.record(chat, w2, r2, 29, "reply", w2, retried)
    seed.commands(
        chat,
        chat,
        first,
        24,
        [
            ("test", "pnpm vitest adapters", "Tests 31 passed (31)"),
            ("command", "tsc --noEmit", ""),
            ("command", "eslint src", ""),
        ],
    )
    seed.run(chat, "Wait for the approver.", 6, None, cost=0.5, model=OPUS, tokens=4000)
    seed.run(
        approver,
        "Check the diff against the spec and the rules.",
        4,
        None,
        model=OPUS,
        tokens=9000,
        sender=chat,
    )
    seed.checklist(
        approver,
        1,
        [
            ("Tests and checks pass", "done"),
            ("Diff matches the spec", "done"),
            ("Under 400 changed lines", "done"),
            ("No protected paths touched", "in_progress"),
            ("No new dependencies", "pending"),
        ],
    )
    seed.workflow_run(
        chat,
        "spec-build-approve",
        ask,
        45,
        [
            ("spec", "done", 44),
            ("approve-spec", "done", 42),
            ("build", "done", 40),
            ("approve", "running", 6),
        ],
        running=True,
    )


def spent(seed: Seed) -> None:
    """OpenTicker's budget and the week's merges (screen 20)."""
    with seed.store.transaction() as conn:
        conn.execute(
            "INSERT INTO budgets (scope, amount_usd, period, warn_at, updated_at)"
            " VALUES (?, 25, 'month', 80, ?)",
            (seed.project.name, seed.at(0)),
        )
        for i, (_, workflow, _, cost, _) in enumerate(WEEK):
            conn.execute(
                "INSERT INTO chat_merges (chat_id, project, workflow, cost_usd, merged_at)"
                " VALUES (?, ?, ?, ?, ?)",
                (f"week-{i}", seed.project.name, workflow, cost, seed.at(30 + i)),
            )


def corrected(seed: Seed) -> None:
    """The three corrections Use pnpm was kept from (screen 19), as corrections.take keeps them."""
    said = [
        ("pnpm please", "team-logos", 60 * 24 * 3),
        ("stop running npm install", "number-roll", 50),
        ("no, use pnpm here", "espn-fix", 45),
    ]
    with seed.store.transaction() as conn:
        for words, chat, ago in said:
            conn.execute(
                "INSERT INTO corrections (project, chat_id, agent_id, entry_id, ts, words, rule,"
                " terms, action_id, action, suggested_at) VALUES (?, ?, ?, 0, ?, ?, ?, '[]', 0, '', ?)",
                (seed.project.name, chat, chat, seed.at(ago), words, words, seed.at(ago)),
            )


def interruption(seed: Seed, tree: Path) -> None:
    chat = seed.agent(
        "interrupt-queue",
        "lead",
        "lead",
        "claude",
        "opus",
        tree,
        40,
        branch="chat/interrupt-queue",
        title="Interruption queue",
        workflow="default",
    )
    ask = "Queue big moves so they show once, without flooding the screen."
    run = seed.run(chat, ask, 40, 12, cost=1.2, model=OPUS, tokens=30000)
    seed.record(chat, chat, run, 40, "message", "user", ask)
    seed.record(
        chat,
        chat,
        run,
        12,
        "reply",
        chat,
        "The plan is ready: 4 steps, 2 workers, about 50 minutes.",
    )
    plans = tree / ".agents" / "tasks" / chat / "plans"
    plans.mkdir(parents=True)
    plan = plans / f"{chat}-plan-1.md"
    plan.write_text(PLAN)
    with seed.store.transaction() as conn:
        conn.execute("UPDATE agents SET plan_state = 'review' WHERE id = ?", (chat,))
        conn.execute(
            "INSERT INTO decisions (agent_id, project, question, options, recommendation, state,"
            " created_at, run_id, kind, plan_path) VALUES (?, ?, ?, ?, NULL, 'open', ?, ?, 'plan', ?)",
            (
                chat,
                seed.project.name,
                f"Review the plan of Interruption queue: {plan}",
                '["Approve", "Approve with my edits", "Keep planning"]',
                seed.at(12),
                run,
                str(plan),
            ),
        )


PLAN = """\
# Plan: interruption queue for big moves

## Goal
When a score or price moves a lot, show it once, prominently, without flooding the screen.

## Approach
Detect big moves in core, queue them, and let the renderer show one banner at a time. No new dependencies.

## Steps
1. core: Add a MoveDetector that flags a change above 5% in one tick (10 min)
2. core: Queue flagged moves; show at most one banner at a time (15 min)
3. renderer: Banner component with dismiss and "show all" (15 min)
4. both: Tests: detector thresholds, queue order, banner a11y (10 min)

## Risks
Thresholds need tuning per market; they live in config so you can change them.

## How we will know it works
Unit tests for the detector and queue; a Preview check of the banner with Reduce Motion on.
"""


def team_logos(seed: Seed, tree: Path) -> None:
    chat = seed.agent(
        "team-logos",
        "lead",
        "lead",
        "claude",
        "opus",
        tree,
        100,
        branch="chat/team-logos",
        title="Team logos in the score row",
        workflow="default",
    )
    workers = [
        seed.agent(f"team-logos-{name}", name, "worker", "claude", "sonnet", tree, 95, parent=chat)
        for name in ("logos", "fallback")
    ]
    ask = "Show team logos next to each score in the row."
    run = seed.run(chat, ask, 100, 72, cost=1.4, model=OPUS, tokens=34000)
    for worker, cost in zip(workers, (0.78, 0.77), strict=True):
        seed.run(
            worker, "Logos in the row.", 95, 75, cost=cost, model=SONNET, tokens=21000, sender=chat
        )
    seed.record(chat, chat, run, 100, "message", "user", ask)
    seed.record(
        chat,
        chat,
        run,
        72,
        "reply",
        chat,
        "Done. Logos load from the team table and fall back to the team's initials. PR #66 is open; "
        "checks pass and the reviewer found no blockers.",
    )


def followed_teams(seed: Seed, root: Path) -> None:
    tree = root / ".worktrees" / "team-logos"
    chat = seed.agent(
        "followed-teams",
        "lead",
        "lead",
        "claude",
        "opus",
        tree,
        200,
        title="Settings: choose followed teams",
        workflow="default",
    )
    ask = "Let me choose which teams the ticker follows, in Settings."
    run = seed.run(chat, ask, 200, 180, cost=0.6, model=OPUS, tokens=14000)
    seed.record(chat, chat, run, 200, "message", "user", ask)
    seed.record(
        chat,
        chat,
        run,
        180,
        "reply",
        chat,
        "Settings has a Teams section now; pick any number of teams.",
    )


def finished(seed: Seed, root: Path) -> None:
    for id_, title, ask, answer, ago in [
        (
            "docs-typo",
            "Docs typo in README",
            "Fix the typo in the README.",
            "Fixed; PR #61 merged.",
            120,
        ),
        (
            "renderer-font",
            "How does the renderer pick a font?",
            "How does the renderer pick a font?",
            "It reads the system font from the theme; no changes.",
            60 * 24 * 5 + 30,
        ),
    ]:
        chat = seed.agent(id_, "lead", "lead", "claude", "sonnet", root, ago + 10, title=title)
        run = seed.run(chat, ask, ago + 10, ago, cost=0.3, model=SONNET, tokens=8000)
        seed.record(chat, chat, run, ago + 10, "message", "user", ask)
        seed.record(chat, chat, run, ago, "reply", chat, answer)
        seed.done(chat, ago)


# Earlier chats of the week, done and archived: (title, workflow, days ago, cost on Claude, tokens on Codex).
WEEK = [
    ("Review PR #59", "review-pr", 3, 0.9, 0),
    ("Bump tauri to 2.4", "solo", 1, 0.4, 0),
    ("Crypto rounding", "default", 4, 1.6, 30000),
    ("Ticker stalls after sleep", "debug", 5, 1.65, 60000),
    ("Battery saver", "default", 6, 0.6, 20000),
]


def week(seed: Seed, root: Path) -> None:
    for i, (title, workflow, days, cost, codex) in enumerate(WEEK):
        ago = days * 24 * 60 + 60
        chat = seed.agent(
            f"week-{i}",
            "lead",
            "lead",
            "claude",
            "opus",
            root,
            ago + 30,
            title=title,
            workflow=workflow,
        )
        seed.run(chat, title, ago + 30, ago, cost=cost, model=OPUS, tokens=int(cost * 20000))
        if codex:
            worker = seed.agent(
                f"week-{i}-codex",
                "worker",
                "worker",
                "codex",
                "gpt-5.2",
                root,
                ago + 25,
                parent=chat,
            )
            seed.run(worker, title, ago + 25, ago + 5, model=GPT, tokens=codex, sender=chat)
        seed.done(chat, ago)
        seed.store.archive(chat)


def no_git(seed: Seed, folder: Path) -> None:
    """sales-forecast: Retrain with December data at work on its copy, and an older chat done."""
    home = Path(seed.store.path).parent
    copy = home / "copies" / "retrain"
    # A real copy with its snapshots, where the service looks for them (config.snapshots_dir).
    copies.make(copies.Copy(copy, home / "snapshots" / seed.project.name / "retrain"), folder)
    (copy / "src" / "features.py").write_text(
        "HOLIDAYS = ['2026-12-24', '2026-12-25', '2026-12-31']\n\n\n"
        "def features(frame):\n"
        "    frame = frame.assign(dow=frame.date.dt.dayofweek)\n"
        "    return frame.assign(holiday=frame.date.astype(str).isin(HOLIDAYS))\n"
    )
    chat = seed.agent(
        "retrain",
        "lead",
        "lead",
        "claude",
        "opus",
        copy,
        20,
        branch="",
        title="Retrain with December data",
        workflow="solo",
    )
    ask = "Retrain the forecast with the December data and compare the error against November."
    run = seed.run(chat, ask, 20, None, cost=0.7, model=OPUS, tokens=18000)
    seed.record(chat, chat, run, 20, "message", "user", ask)
    seed.record(
        chat,
        chat,
        run,
        19,
        "reply",
        chat,
        "Loaded 31 new days. I'll refit both models and keep the seasonal baseline for comparison.",
    )
    seed.commands(
        chat,
        chat,
        run,
        4,
        [("test", "python -m pytest", "9 passed"), ("command", "papermill forecast.ipynb", "")],
    )
    seed.checklist(
        chat,
        1,
        [
            ("Load December", "done"),
            ("Refit the models", "done"),
            ("Compare against November", "in_progress"),
        ],
    )
    old = seed.agent(
        "clean-csvs",
        "lead",
        "lead",
        "claude",
        "sonnet",
        folder,
        60 * 24 * 3,
        branch="",
        title="Clean the store CSVs",
    )
    done = seed.run(
        old,
        "Clean the store CSVs.",
        60 * 24 * 3,
        60 * 24 * 3 - 20,
        cost=0.2,
        model=SONNET,
        tokens=5000,
    )
    seed.record(old, old, done, 60 * 24 * 3, "message", "user", "Clean the store CSVs.")
    seed.done(old, 60 * 24 * 3 - 20)


def empty(seed: Seed, root: Path) -> None:
    """OpenTicker before anything was learned or spent, with no tracker (screens 26 to 28): its
    chats stay, as the images show them, but no turn reported a cost, its memory is gone, and
    without a remote nor Linear only its own issues could show, of which it has none."""
    with seed.store.transaction() as conn:
        conn.execute("DELETE FROM run_usage")
        conn.execute("UPDATE runs SET cost_usd = NULL")
    for folder in (".agents/memory", ".knowledge", ".agents/issues"):
        shutil.rmtree(root / folder)
    repo.git(root, "add", "-A")
    repo.git(root, "commit", "-q", "-m", "Start afresh", when=seed.now - timedelta(hours=1))
    repo.git(root, "remote", "remove", "origin")


def two_repos(seed: Seed, folder: Path) -> None:
    """AlphaLox's chats (screen 30): Sign in with passkeys at work in both repos, in a real
    workspace (repo_trees.py), and the rest of its list."""
    home = Path(seed.store.path).parent
    places = home / "worktrees" / seed.project.name
    root, branch = places / "passkeys", "chat/passkeys"
    copy = copies.Copy(root, home / "snapshots" / seed.project.name / "passkeys")
    copies.make(copy, folder, ("backend", "frontend"))
    starts = repo.workspace(folder, root, branch)
    chat = seed.agent(
        "passkeys",
        "lead",
        "lead",
        "claude",
        "opus",
        root,
        21,
        branch="",
        title="Sign in with passkeys",
        workflow="default",
    )
    api = seed.agent("passkeys-api", "api", "worker", "claude", "sonnet", root, 18, parent=chat)
    web = seed.agent("passkeys-web", "web", "worker", "claude", "sonnet", root, 18, parent=chat)
    ask = 'Add sign-in with passkeys. The login page needs a "Use a passkey" button.'
    first = seed.run(chat, ask, 21, 18, cost=0.8, model=OPUS, tokens=18000)
    seed.record(chat, chat, first, 21, "message", "user", ask)
    seed.record(
        chat,
        chat,
        first,
        21,
        "reply",
        chat,
        "This needs both repos. **api** adds the WebAuthn endpoints in **backend**; **web** adds the "
        "button and the browser calls in **frontend**. Each repo gets its own branch, "
        "`chat/passkeys`.",
    )
    seed.run(chat, "Wait for both workers.", 0.3, None, cost=0.3, model=OPUS, tokens=6000)
    api_run = seed.run(
        api, "WebAuthn endpoints.", 18, 6, cost=0.9, model=SONNET, tokens=30000, sender=chat
    )
    web_run = seed.run(
        web, "The passkey button.", 18, None, cost=0.6, model=SONNET, tokens=20000, sender=chat
    )
    back, front = root / "backend", root / "frontend"
    repo.write(back, files.ROUTES_PASSKEY)
    seed.edit(chat, api, api_run, 13, back, "src/routes.rs", since="HEAD", within="backend/")
    repo.write(back, files.PASSKEY)
    seed.edit(chat, api, api_run, 7, back, "src/auth/passkey.rs", since="HEAD", within="backend/")
    seed.commands(
        chat,
        api,
        api_run,
        6,
        [("test", "cargo test", "test result: ok. 64 passed"), ("command", "cargo clippy", "")],
    )
    repo.write(front, files.LOGIN_PASSKEY)
    seed.edit(chat, web, web_run, 2, front, "src/pages/Login.tsx", since="HEAD", within="frontend/")
    hook = "src/hooks/usePasskey.ts"
    seed.edit(chat, web, web_run, 0.5, front, hook, done=False, within="frontend/")
    # Committed, as the profile does after a step: what Open PR has to open (screen 35).
    repo.commit(back, "auth: passkey endpoints", {}, seed.now - timedelta(minutes=6), author="api")
    repo.commit(front, "login: a passkey button", {}, seed.now - timedelta(minutes=2), author="web")
    seed.repos(
        chat,
        branch,
        backend={
            "base_ref": "feat/auth",
            "start": starts["backend"],
            "added": 120,
            "removed": 0,
            "edited_by": api,
            "tests": 1,
        },
        frontend={"start": starts["frontend"], "added": 41, "removed": 6, "edited_by": web},
    )
    seed.checklist(
        chat,
        0,
        [
            ("Split by repo", "done"),
            ("Wait for both workers", "in_progress"),
            ("Review", "pending"),
        ],
    )
    seed.checklist(
        api, 6, [("Passkey start", "done"), ("Passkey finish", "done"), ("cargo test", "done")]
    )
    seed.checklist(
        web,
        0,
        [
            ('"Use a passkey" button on Login', "done"),
            ("usePasskey hook", "in_progress"),
            ("Error states", "pending"),
        ],
    )
    seed.workflow_run(
        chat,
        "default",
        ask,
        21,
        [("plan", "done", 21), ("approve-plan", "done", 20), ("build", "running", 19)],
        running=True,
    )
    # What the others changed, as the service recorded it: their worktrees are not made.
    changed: dict[str, dict[str, dict[str, Any]]] = {
        "rate-limit": {"backend": {"added": 38, "removed": 2, "tests": 1}},
        "dark-settings": {"frontend": {"added": 64, "removed": 12}},
        "pnpm": {"backend": {"added": 9, "removed": 4}, "frontend": {"added": 21, "removed": 30}},
        "cors": {"backend": {"added": 6, "removed": 1, "merged": 1}},
    }
    for id_, title, ask, minutes, state in [
        ("rate-limit", "Rate limit the login route", "Rate limit the login route.", 60, "working"),
        (
            "toasts",
            "Pick a toast library",
            "Pick a toast library for the frontend.",
            120,
            "waiting",
        ),
        (
            "dark-settings",
            "Dark mode for settings",
            "Dark mode for the settings page.",
            60 * 24,
            "review",
        ),
        ("pnpm", "Move to pnpm", "Move both repos to pnpm.", 60 * 48, "review"),
        ("cors", "Fix CORS on staging", "Fix CORS on staging.", 60 * 72, "done"),
        (
            "cookie",
            "Where is the session cookie set?",
            "Where is the session cookie set?",
            60 * 24 * 4,
            "done",
        ),
    ]:
        lead = seed.agent(
            id_,
            "lead",
            "lead",
            "claude",
            "sonnet",
            places / id_,
            minutes + 10,
            branch="",
            title=title,
        )
        seed.repos(id_, f"chat/{id_}", **changed.get(id_, {}))
        run = seed.run(
            lead,
            ask,
            minutes + 10,
            None if state == "working" else minutes,
            cost=0.2,
            model=SONNET,
            tokens=6000,
        )
        seed.record(lead, lead, run, minutes + 10, "message", "user", ask)
        if state == "waiting":
            with seed.store.transaction() as conn:
                conn.execute(
                    "INSERT INTO decisions (agent_id, project, question, options, recommendation,"
                    " state, created_at, run_id) VALUES (?, ?, ?, ?, ?, 'open', ?, ?)",
                    (
                        lead,
                        seed.project.name,
                        "Which toast library should the frontend use?",
                        '["sonner", "react-hot-toast"]',
                        "sonner",
                        seed.at(minutes),
                        run,
                    ),
                )
        if state == "done":
            seed.done(lead, minutes)


def hands_on(seed: Seed, folder: Path) -> None:
    """Ethera's chats (screens 32 to 34): Invoice export to CSV has finished its work in both repos and
    committed none of it, since the project is worked hands-on, so it is ready to test; and the rest
    of its list."""
    home = Path(seed.store.path).parent
    places = home / "worktrees" / seed.project.name
    root, branch = places / "invoice-csv", "chat/invoice-csv"
    copy = copies.Copy(root, home / "snapshots" / seed.project.name / "invoice-csv")
    copies.make(copy, folder, ("backend", "frontend"))
    starts = repo.workspace(folder, root, branch)
    title, ask = "Invoice export to CSV", "Export the filtered invoices to CSV"
    chat = seed.agent(
        "invoice-csv", "lead", "lead", "claude", "opus", root, 40, branch="", title=title
    )
    run = seed.run(chat, ask, 40, 0, cost=0.9, model=OPUS, tokens=20000)
    seed.record(chat, chat, run, 40, "message", "user", ask)
    for name in ("backend", "frontend"):
        worker = seed.agent(
            f"invoice-csv-{name}", name, "worker", "claude", "sonnet", root, 38, parent=chat
        )
        seed.run(worker, f"The {name}.", 38, 4, cost=0.4, model=SONNET, tokens=9000, sender=chat)
    repo.write(root / "backend", files.ETHERA_BACKEND_CHANGED)
    repo.write(root / "frontend", files.ETHERA_FRONTEND_CHANGED)
    seed.repos(
        chat,
        branch,
        backend={"start": starts["backend"], "added": 103, "removed": 2},
        frontend={"start": starts["frontend"], "added": 82, "removed": 5},
    )
    seed.ready(chat, run, 0)
    automation.change(seed.store, seed.project.name, preset="hands-on")
    ports = {"backend": 3001, "frontend": 5173}
    run_commands.confirm(
        seed.store,
        seed.project,
        [{"repo": n, "name": n, "command": "pnpm dev", "port": port} for n, port in ports.items()],
    )
    for id_, name, minutes, done in [
        ("billing-seats", "Team seats on the billing page", 60, False),
        ("trial-banner", "Fix the trial banner on mobile", 180, False),
        ("stripe-retries", "Stripe webhook retries", 60 * 24, False),
        ("audit-log", "Audit log for admins", 60 * 48, False),
        ("rename-team", "Rename workspace to team", 60 * 72, True),
        ("slow-signup", "Why is signup slow?", 60 * 24 * 4, True),
    ]:
        lead = seed.agent(
            id_,
            "lead",
            "lead",
            "claude",
            "sonnet",
            places / id_,
            minutes + 10,
            branch="",
            title=name,
        )
        seed.repos(id_, f"chat/{id_}")
        run = seed.run(lead, f"{name}.", minutes + 10, minutes, cost=0.2, model=SONNET, tokens=6000)
        seed.record(lead, lead, run, minutes + 10, "message", "user", f"{name}.")
        if done:
            seed.done(lead, minutes)


def few(seed: Seed) -> Path:
    """The other chats of a short list of Ethera's (screens 67 and 69); where its worktrees are."""
    day = 60 * 24
    places = Path(seed.store.path).parent / "worktrees" / seed.project.name
    for id_, title, minutes, state in [
        ("billing-seats", "Team seats on the billing page", 0, "working"),
        ("trial-banner", "Fix the trial banner on mobile", 180, "waiting"),
        ("stripe-retries", "Stripe webhook retries", day, "review"),
        ("rename-team", "Rename workspace to team", day * 3, "done"),
        ("slow-signup", "Why is signup slow?", day * 4, "done"),
    ]:
        lead = seed.agent(
            id_, "lead", "lead", "claude", SONNET, places / id_, minutes + 10, branch="",
            title=title,
        )  # fmt: skip
        ended = None if state == "working" else minutes
        run = seed.run(lead, title, minutes + 10, ended, cost=0.2, model=SONNET, tokens=6000)
        seed.record(lead, lead, run, minutes + 10, "message", "user", f"{title}.")
        if state == "waiting":
            seed.asks(lead, run, minutes, TRIAL_PLAN, ["Go ahead", "Change it"])
        if state == "done":
            seed.done(lead, minutes)
    return places


def issue_draft(seed: Seed) -> None:
    """A chat asked to set up an issue (screen 67): its lead's draft waits for your OK."""
    places = few(seed)
    asked = "exports die for big teams. set up an issue for this"
    chat = seed.agent(
        "big-exports", "lead", "lead", "claude", OPUS, places / "big-exports", 0.4, branch="",
        title="Exports fail for big teams",
    )  # fmt: skip
    workflow_picks.open_pick(seed.store, chat)
    workflow_picks.choose(seed.store, chat, workflow_picks.NONE, "")
    run = seed.run(chat, asked, 0.4, 0.25, cost=0.03, model=OPUS, tokens=3000)
    seed.record(chat, chat, run, 0.4, "message", "user", asked)
    said = (
        "I looked for an open issue and found none about this. #188 is about the file’s name, not the"
        " timeout. Here’s the draft. You can edit it before it goes."
    )
    seed.record(chat, chat, run, 0.25, "reply", chat, said)
    request = {
        "action": issue_actions.CREATE,
        "where": "backend",
        "at": "github.com/ethera/backend",
        "issue": "",
        "title": "CSV export times out above 10,000 invoices",
        "body": (
            "### What’s wrong\nExporting a large team’s invoices fails after 30 seconds, and the"
            " button gives no message.\n\n### Where\n`backend/app/csv.py:41` reads every invoice"
            " before it writes the first line.\n\n### Done when\n50,000 invoices export without a"
            " timeout, and the button shows progress."
        ),
        "labels": ["bug", "area: export"],
        "unlabel": [],
        "issues": [],
    }
    labels = ["bug", "enhancement", "documentation", "area: export", "area: billing"]
    where = {
        "source": "github", "name": "backend", "host": "GitHub", "at": request["at"],
        "public": True, "labels": labels,
    }  # fmt: skip
    card = issue_actions.card_of(
        request,
        {"where": where, "issue": None},
        "Your profile asks before something is posted as you.",
    )
    card["asked"] = request
    agent = seed.store.get_agent(chat)
    assert agent
    question = decisions.item(issue_actions.question_of(card), [card["confirm"], "Cancel"], None)
    with seed.store.connection() as conn:
        asked_as = decisions.insert(conn, agent, [question], issue_actions.KIND, candidate=card)
        conn.execute(
            "UPDATE decisions SET created_at = ?, run_id = ? WHERE id = ?",
            (seed.at(0.25), run, asked_as),
        )


def setup(seed: Seed, folder: Path) -> None:
    """What sets up the copies of Ethera's repos (screen 68): chosen for frontend, only found for
    backend; and a chat whose copy of frontend could not be set up (screen 69), with the rest of its
    list."""
    for name, lock in (("backend", "uv.lock"), ("frontend", "pnpm-lock.yaml")):
        when = seed.now - timedelta(days=2)
        repo.commit(folder / name, f"Lock what {name} needs", {lock: "# demo\n"}, when)
    # What the env files hold is made up. In backend its own start from a file for worktrees.
    values = [f"SETTING_{number}=demo\n" for number in range(12)]
    for name, path, text in (
        ("backend", ".env", "".join(values)),
        ("backend", ".env.worktree", "".join(values)),
        ("frontend", ".env.local", "".join(values)),
        ("frontend", "packages/mail/.env", "".join(values[:3])),
    ):
        (folder / name / path).parent.mkdir(parents=True, exist_ok=True)
        (folder / name / path).write_text(text)
        with open(folder / name / ".git/info/exclude", "a") as rules:
            rules.write(f"/{path}\n")
    env_files.choose(seed.store, seed.project, "backend", env_files.LEAD)
    frozen = "pnpm install --frozen-lockfile"
    worktree_setup.confirm(seed.store, seed.project, "frontend", frozen)
    places = few(seed)

    asked = "Add a “paid on” date to invoices, in the table and on the page."
    chat = seed.agent(
        "paid-on", "lead", "lead", "claude", OPUS, places / "paid-on", 3.6, branch="",
        title="Paid-on date for invoices",
    )  # fmt: skip
    run = seed.run(chat, asked, 3.5, 3.1, cost=0.03, model=OPUS, tokens=3000)
    why = "This task changes the database, so it shouldn’t share yours."
    env_files.pick(seed.store, chat, "backend", env_files.Pick(env_files.OWN, "lead", why))
    seed.record(chat, chat, run, 3.5, "message", "user", asked)
    said = (
        "**package.json** in frontend names a newer **date-fns** than its lockfile, already on"
        " **develop**. I can update the lockfile in this chat and go on. Is that fine?"
    )
    seed.record(chat, chat, run, 3.1, "reply", chat, said)
    seed.asks(chat, run, 3.1, "Is that fine?", ["Yes, update it", "No, I’ll fix develop"])
    tail = (
        'ERR_PNPM_OUTDATED_LOCKFILE Cannot install with "frozen-lockfile"\n'
        "because pnpm-lock.yaml is not up to date with package.json"
    )
    for name, command, state, seconds, why, lines in (
        ("backend", "uv sync", worktree_setup.READY, 11, None, ""),
        ("frontend", frozen, worktree_setup.FAILED, 4, "exit 1", tail),
    ):
        worktree_setup.put(
            seed.store,
            worktree_setup.Setup(
                chat, chat, name, run, "", command, state, seed.at(3.4), seconds, why, lines, ""
            ),
        )


TRIAL_PLAN = "Show the trial banner above the page on a phone, and keep it to one line."


def easy(seed: Seed, folder: Path, *, working: bool = False) -> None:
    """Ethera's chats (screens 41 to 47): Invoice export to CSV, split by its lead into a route in
    backend and a button in frontend, each committed by its worker, then reviewed; and the rest of
    its list. `working`: the same chat before the button is done (screen 42)."""
    home = Path(seed.store.path).parent
    places = home / "worktrees" / seed.project.name
    root, branch = places / "invoice-export", "orch/invoice-export"
    copy = copies.Copy(root, home / "snapshots" / seed.project.name / "invoice-export")
    copies.make(copy, folder, ("backend", "frontend"))
    starts = repo.workspace(folder, root, branch)
    back, front = root / "backend", root / "frontend"

    def ago(clock: str) -> float:
        """The minutes since that time of the scene's day."""
        hour, minute = map(int, clock.split(":"))
        return (seed.now.hour - hour) * 60 + seed.now.minute - minute

    chat = seed.agent(
        "invoice-export", "lead", "lead", "claude", OPUS, root, ago("13:02"), branch="",
        title="Invoice export to CSV", purpose="Plans the task, splits it and checks the result",
    )  # fmt: skip
    route = seed.agent(
        "csv-export-route", "CSV export route", "worker", "claude", SONNET, root, ago("13:05"),
        parent=chat, purpose="Adds GET /invoices/export.csv in backend",
    )  # fmt: skip
    button = seed.agent(
        "export-button", "Export button", "worker", "codex", GPT, root, ago("13:05"),
        parent=chat, purpose="Adds the Export CSV button in frontend",
    )  # fmt: skip
    review = seed.agent(
        "review-the-export", "Review the export", "reviewer", "claude", SONNET, root, ago("13:29"),
        parent=chat, purpose="Reads both changes against the plan",
    )  # fmt: skip

    ask = "Add a CSV export to the invoice list. It should export what the list shows."
    split = (
        "Split it in two: **CSV export route** in backend and **Export button** in frontend. "
        "backend first, so the button can call the route."
    )
    first = seed.run(
        chat, ask, ago("13:02"), ago("13:05"), result=split, cost=0.2, model=OPUS, tokens=9000
    )
    seed.record(chat, chat, first, ago("13:02"), "message", "user", ask)
    seed.record(chat, chat, first, ago("13:05"), "reply", chat, split)

    def commit(
        agent: str, run: int, tree: Path, subject: str, changed: dict, clock: str, why: str = ""
    ) -> str:
        """The agent's edits and its commit of them, with `why` as its body; the commit's id."""
        repo.write(tree, changed)
        within = f"{tree.name}/"
        program = "codex" if agent == button else "claude"
        for path in changed:
            seed.edit(
                chat, agent, run, ago(clock), tree, path, program, since="HEAD", within=within
            )
        when = seed.now - timedelta(minutes=ago(clock))
        sha = repo.commit(tree, f"{subject}\n\n{why}", {}, when, author="you")
        said = f"[{branch} {sha[:7]}] {subject}"
        seed.commands(
            chat, agent, run, ago(clock), [("command", f"git commit -am '{subject}'", said)]
        )
        return sha

    def done(agent: str, run: int, clock: str, answer: dict[str, Any]) -> None:
        seed.record(chat, agent, run, ago(clock), "reply", agent, json.dumps(answer))

    def answer(summary: str, commits: dict[str, str], tests: str, still: list[str]) -> dict:
        listed = [{"hash": sha, "subject": subject} for sha, subject in commits.items()]
        rest = {"tests": tests, "open": still, "memory": []}
        return {"status": "done", "summary": summary, "branch": branch, "commits": listed, **rest}

    brief = files.lines(
        "Add GET /invoices/export.csv in backend.",
        "It takes the same query as GET /invoices.",
        "Stream the rows: a large export must not load into memory.",
        "Amounts keep two decimals.",
        "Dates are ISO.",
        "Name the file invoices.csv.",
        "Test the filters.",
        "Test an empty list.",
        "Test the amounts.",
        "Commit the route and its tests apart.",
        "Tell Export button the route's path.",
        "Leave frontend alone.",
    )
    route_run = seed.run(
        route, brief, ago("13:05"), ago("13:19"), cost=0.62, model=SONNET, tokens=30000, sender=chat
    )
    seed.record(chat, route, route_run, ago("13:05"), "team", chat, brief, recipient=route)
    start = "Start with the route; Export button waits for its path."
    seed.message(chat, chat, route, route_run, ago("13:05"), start)
    for read in ("app/routers/invoices.py", "app/models.py", "app/settings.py"):
        seed.record(
            chat, route, route_run, ago("13:06"), "tool", route,
            json.dumps({"file_path": f"backend/{read}"}), tool="Read", call_id=seed.call_id(), ok=1,
        )  # fmt: skip
    subject, test_subject = (
        "Add GET /invoices/export.csv with the list's filters",
        "Test the export route",
    )
    added = commit(route, route_run, back, subject, files.EASY_ROUTE, "13:12", files.EASY_ROUTE_WHY)
    tested = commit(route, route_run, back, test_subject, files.EASY_ROUTE_TEST, "13:17")
    tests = "pytest tests/test_export.py"
    seed.commands(
        chat, route, route_run, ago("13:18"),
        [
            ("test", tests, "6 passed"),
            ("command", "ruff check", "All checks passed!"),
            ("command", "ruff format --check", "5 files already formatted"),
            ("test", tests, "6 passed"),
            ("command", "git status --short", ""),
            ("test", "pytest", "54 passed"),
        ],
    )  # fmt: skip
    path = "The route is GET /invoices/export.csv and takes the same query as the list."
    seed.message(chat, route, button, route_run, ago("13:19"), path)
    said = answer(
        "The route streams the invoices the list shows, with the same filters, as CSV. Amounts "
        "keep two decimals and dates are ISO.",
        {added: subject, tested: test_subject},
        "6 new, 48 pass · backend/tests/test_export.py",
        ["Exports over 10,000 rows aren't paged yet."],
    )
    seed.answered(route_run, said)
    done(route, route_run, "13:19", said)

    if working:
        seed.checklist(
            route, ago("13:19"), [("Add the route", "done"), ("Test the filters", "done")]
        )
        easy_button(seed, chat, button, front)
        seed.repos(
            chat,
            branch,
            backend={"start": starts["backend"], "added": 103, "removed": 2, "edited_by": route},
            frontend={"start": starts["frontend"], "added": 5, "removed": 1, "edited_by": button},
        )
        easy_list(seed, folder, places, ago("13:15"))
        return

    brief = "Add an Export CSV button to the invoice list in frontend. Wait for the route's path."
    button_run = seed.run(
        button, brief, ago("13:18"), ago("13:29"), cost=0.38, model=GPT, tokens=20000, sender=chat
    )
    seed.record(chat, button, button_run, ago("13:18"), "team", chat, brief, recipient=button)
    seed.message(chat, button, route, button_run, ago("13:21"), "Thanks, using it as is.")
    subject, second = "Add the Export CSV button", "Pass the list filters to the export"
    made = commit(button, button_run, front, subject, files.EASY_BUTTON, "13:24")
    passed = commit(button, button_run, front, second, files.EASY_FILTERS, "13:28")
    said = answer(
        "The invoice list has an Export CSV button. It passes the list's filters.",
        {made: subject, passed: second},
        "vitest: 31 pass",
        [],
    )
    seed.answered(button_run, said)
    done(button, button_run, "13:29", said)

    brief = "Read both changes against the plan."
    review_run = seed.run(
        review, brief, ago("13:29"), ago("13:34"), cost=0.12, model=SONNET, tokens=9000, sender=chat
    )
    seed.record(chat, review, review_run, ago("13:29"), "team", chat, brief, recipient=review)
    said = {
        "verdict": "approve",
        "summary": "Both changes follow the plan. No blockers.",
        "findings": [],
    }
    seed.answered(review_run, said)
    done(review, review_run, "13:34", said)

    outcome = (
        "Invoices can be exported to CSV. **backend** has a new export route that uses the list's "
        "filters, and **frontend** has an Export CSV button on the invoice list. The reviewer "
        "found no blockers."
    )
    last = seed.run(
        chat, "Check the result.", ago("13:34"), ago("13:40"), result=outcome, cost=0.21,
        model=OPUS, tokens=9000, sender=chat,
    )  # fmt: skip
    seed.record(chat, chat, last, ago("13:40"), "reply", chat, outcome)
    seed.repos(
        chat,
        branch,
        backend={
            "start": starts["backend"],
            "added": 103,
            "removed": 2,
            "edited_by": route,
            "tests": 1,
        },
        frontend={"start": starts["frontend"], "added": 22, "removed": 5, "edited_by": button},
    )

    seed.passed(chat, last, ago("13:40"), ["pnpm lint"])
    ports = {"backend": 3001, "frontend": 5173}
    run_commands.confirm(
        seed.store,
        seed.project,
        [{"repo": n, "name": n, "command": "pnpm dev", "port": port} for n, port in ports.items()],
    )
    easy_list(seed, folder, places, ago("13:15"))


def easy_button(seed: Seed, chat: str, button: str, front: Path) -> None:
    """Export button at work, eight minutes in: one edit, its tests running, and who does what."""
    brief = "Add an Export CSV button to the invoice list in frontend."
    run = seed.run(button, brief, 8, None, cost=0.2, model=GPT, tokens=12000, sender=chat)
    seed.record(chat, button, run, 8, "team", chat, brief, recipient=button)
    start = "Adding the button next to the list's filters, so it exports what the list shows."
    seed.record(chat, button, run, 7, "reply", button, start, provider="codex")
    repo.write(front, files.EASY_BUTTON_FIRST)
    path = "src/InvoiceList.tsx"
    seed.edit(chat, button, run, 0, front, path, "codex", since="HEAD", within="frontend/")
    row = seed.record(
        chat, button, run, 0, "test", button, "cd frontend && pnpm test",
        provider="codex", tool="shell", call_id=seed.call_id(),
    )  # fmt: skip
    with seed.store.transaction() as conn:
        conn.execute("UPDATE chat_record SET batch = id WHERE id = ?", (row,))
    # Its lead waits for it in a turn of its own, or the workflow would start one.
    seed.run(chat, "Go on.", 23, None, cost=0.1, model=OPUS, tokens=4000)
    seed.checklist(
        chat,
        0,
        [
            ("Split the work in two", "done"),
            ("Wait for both workers", "in_progress"),
            ("Review both changes", "pending"),
            ("Open the pull requests", "pending"),
        ],
    )
    seed.checklist(
        button,
        0,
        [
            ("Read the route", "done"),
            ("Button on the list", "done"),
            ("Link the filters", "in_progress"),
            ("Tests", "pending"),
            ("Commit", "pending"),
        ],
    )
    steps = [("plan", "done", 26.0), ("build", "running", 23.0)]
    seed.workflow_run(chat, "default", "Invoice export", 26, steps, running=True)


def easy_list(seed: Seed, folder: Path, places: Path, seats: float) -> None:
    """The other chats of Ethera's list; `seats`: how long ago the first of them made its commit."""
    day = 60 * 24
    for id_, title, minutes, state in [
        ("billing-seats", "Team seats on the billing page", 0, "working"),
        ("trial-banner", "Fix the trial banner on mobile", 180, "waiting"),
        ("stripe-retries", "Stripe webhook retries", day, "review"),
        ("audit-log", "Audit log for admins", day * 2, "review"),
        ("rename-team", "Rename workspace to team", day * 3, "done"),
        ("slow-signup", "Why is signup slow?", day * 4, "done"),
    ]:
        lead = seed.agent(
            id_, "lead", "lead", "claude", SONNET, places / id_, minutes + 10, branch="",
            title=title,
        )  # fmt: skip
        if state == "working":
            _seats(seed, folder, lead, places / id_, f"orch/{id_}", seats)
        else:
            seed.repos(id_, f"orch/{id_}")
        ended = None if state == "working" else minutes
        run = seed.run(lead, f"{title}.", minutes + 10, ended, cost=0.2, model=SONNET, tokens=6000)
        seed.record(lead, lead, run, minutes + 10, "message", "user", f"{title}.")
        if state == "waiting":
            seed.asks(lead, run, minutes, TRIAL_PLAN, ["Go ahead", "Change it"])
        if state == "done":
            seed.done(lead, minutes)


def _seats(seed: Seed, folder: Path, chat: str, root: Path, branch: str, minutes: float) -> None:
    """The worktree of Team seats on the billing page, with the commit its agent made in backend
    that long ago (screens 44 and 45)."""
    home = Path(seed.store.path).parent
    copies.make(
        copies.Copy(root, home / "snapshots" / seed.project.name / root.name),
        folder,
        ("backend", "frontend"),
    )
    starts = repo.workspace(folder, root, branch)
    worker = seed.agent(
        "seats-button", "Export button", "worker", "codex", GPT, root, minutes + 5,
        parent=chat, purpose="Shows the seats on the billing page",
    )  # fmt: skip
    run = seed.run(
        worker, "Show the seat count.", minutes + 5, minutes, cost=0.1, model=GPT, tokens=5000,
        sender=chat,
    )  # fmt: skip
    subject = "Seat count on the billing page"
    when = seed.now - timedelta(minutes=minutes)
    sha = repo.commit(root / "backend", subject, files.EASY_SEATS, when, author="you")
    made = ("command", f"git commit -am '{subject}'", f"[{branch} {sha[:7]}] {subject}")
    seed.commands(chat, worker, run, minutes, [made])
    seed.repos(
        chat,
        branch,
        backend={"start": starts["backend"], "added": 12, "removed": 0, "edited_by": worker},
        frontend={"start": starts["frontend"], "changed": 0},
    )


def quick_action(seed: Seed, folder: Path) -> None:
    """A chat asked to open a pull request from develop into main (screen 56): its lead's card waits
    for your OK, in two of the three repositories; and the other chats of the list."""
    places = Path(seed.store.path).parent / "worktrees" / seed.project.name
    day = 60 * 24
    for id_, title, minutes, state in [
        ("invoice-export", "Invoice export to CSV", 60, "done"),
        ("trial-banner", "Fix the trial banner on mobile", 180, "waiting"),
        ("stripe-retries", "Stripe webhook retries", day, "review"),
        ("audit-log", "Audit log for admins", day * 2, "review"),
        ("rename-team", "Rename workspace to team", day * 3, "done"),
        ("slow-signup", "Why is signup slow?", day * 4, "done"),
    ]:
        lead = seed.agent(
            id_, "lead", "lead", "claude", SONNET, places / id_, minutes + 10, branch="",
            title=title,
        )  # fmt: skip
        run = seed.run(lead, title, minutes + 10, minutes, cost=0.2, model=SONNET, tokens=6000)
        seed.record(lead, lead, run, minutes + 10, "message", "user", f"{title}.")
        if state == "waiting":
            seed.asks(lead, run, minutes, TRIAL_PLAN, ["Go ahead", "Change it"])
        if state == "done":
            seed.done(lead, minutes)

    asked = "open a PR from develop into main"
    chat = seed.agent(
        "open-pr", "lead", "lead", "claude", OPUS, places / "open-pr", 0.4, branch="",
        title="Open a PR from develop into main",
    )  # fmt: skip
    workflow_picks.open_pick(seed.store, chat)
    workflow_picks.choose(seed.store, chat, workflow_picks.NONE, "")
    run = seed.run(chat, asked, 0.4, 0.3, cost=0.03, model=OPUS, tokens=3000)
    seed.record(chat, chat, run, 0.4, "message", "user", asked)
    said = (
        "develop is ahead of main in two repos. Here's what I'll open. The description lists what"
        " changed since 2.4, from the commits."
    )
    seed.record(chat, chat, run, 0.3, "reply", chat, said)
    command = "gh pr create --base main --head develop"
    parts = [
        Part(
            Repo(name, folder / name, "origin"), command, (), lambda: "", "develop", "main",
            commits, count,
        )
        for name, commits, count in (("backend", 7, 12), ("frontend", 9, 15))
    ]  # fmt: skip
    request = Request(
        "open_pull_request", "develop", "main", title="Release 2.5: invoice CSV export, trial banner fix"
    )  # fmt: skip
    same = [(Repo("admin", folder / "admin", "origin"), "develop and main are the same")]
    card = quick_actions.card_of(
        Plan(request, parts, same), "Your profile asks before pull requests."
    )
    agent = seed.store.get_agent(chat)
    assert agent
    question = decisions.item(quick_actions.question_of(card), [card["confirm"], "Cancel"], None)
    with seed.store.connection() as conn:
        asked_as = decisions.insert(conn, agent, [question], quick_actions.KIND, candidate=card)
        conn.execute(
            "UPDATE decisions SET created_at = ?, run_id = ? WHERE id = ?",
            (seed.at(0.3), run, asked_as),
        )


def outside_change(seed: Seed, folder: Path) -> None:
    """A chat asked for two changes outside the code (screen 64), whose cards wait for your OK: one
    in production, and one in test whose old text could not be read; and the other chats."""
    places = Path(seed.store.path).parent / "worktrees" / seed.project.name
    day = 60 * 24
    for id_, title, minutes, state in [
        ("trial-banner", "Fix the trial banner on mobile", 180, "waiting"),
        ("stripe-retries", "Stripe webhook retries", day, "review"),
        ("rename-team", "Rename workspace to team", day * 3, "done"),
        ("slow-signup", "Why is signup slow?", day * 4, "done"),
    ]:
        lead = seed.agent(
            id_, "lead", "lead", "claude", SONNET, places / id_, minutes + 10, branch="",
            title=title,
        )  # fmt: skip
        run = seed.run(lead, title, minutes + 10, minutes, cost=0.2, model=SONNET, tokens=6000)
        seed.record(lead, lead, run, minutes + 10, "message", "user", f"{title}.")
        if state == "waiting":
            seed.asks(lead, run, minutes, TRIAL_PLAN, ["Go ahead", "Change it"])
        if state == "done":
            seed.done(lead, minutes)

    seats = seed.agent(
        "billing-seats", "lead", "lead", "claude", SONNET, places / "billing-seats", 20, branch="",
        title="Team seats on the billing page",
    )  # fmt: skip
    run = seed.run(seats, "Team seats.", 20, 12, cost=0.1, model=SONNET, tokens=4000)
    seed.record(seats, seats, run, 20, "message", "user", "Show the team's seats on billing.")
    picker = seed.agent(
        "seat-picker", "Seat picker", "worker", "codex", GPT, places / "billing-seats", 12,
        parent=seats, purpose="Picks the number of seats",
    )  # fmt: skip
    brief = "Add the seat picker."
    run = seed.run(picker, brief, 12, None, cost=0.1, model=GPT, tokens=5000, sender=seats)
    seed.record(seats, picker, run, 12, "team", seats, brief, recipient=picker)
    steps = [("Read the page", "done"), ("Seat picker", "in_progress"), ("Price", "pending")]
    seed.checklist(picker, 0, [*steps, ("Tests", "pending")])

    asked = (
        "make the minimum password 10 characters in production, and have the support assistant"
        " answer billing questions first"
    )
    chat = seed.agent(
        "longer-passwords", "lead", "lead", "claude", OPUS, places / "longer-passwords", 0.4,
        branch="", title="Longer passwords and billing first",
    )  # fmt: skip
    workflow_picks.open_pick(seed.store, chat)
    workflow_picks.choose(seed.store, chat, workflow_picks.NONE, "")
    run = seed.run(chat, asked, 0.4, 0.17, cost=0.05, model=OPUS, tokens=4000)
    seed.record(chat, chat, run, 0.4, "message", "user", asked)
    said = (
        "WorkOS is at 8 characters now. I checked the code too: the sign-up form still says “at"
        " least 8”. I’ll fix that after this, if you like."
    )
    seed.record(chat, chat, run, 0.17, "reply", chat, said)
    answers = (
        "Answer billing questions first. Link the invoice page when someone asks for a receipt."
    )
    for name, environment, tool, arguments, words in [
        (
            "WorkOS", connections.PRODUCTION, "update_password_policy", {"minimum_length": 10},
            {
                "setting": "Minimum password length", "before": "8", "argument": "minimum_length",
                "unit": "characters",
                "affects": "New passwords only. People who sign in today keep theirs.",
            },
        ),
        (
            "Microsoft-Foundry", connections.TEST, "agent_update",
            {"agent": "support-assistant", "instructions": answers},
            {"setting": "Instructions of **support-assistant**", "argument": "instructions", "affects": ""},
        ),
    ]:  # fmt: skip
        found = connection_access.Allowed(
            name, name.replace("-", " "), environment, connection_access.ASK, ""
        )
        card = outside_changes.card_of(found, tool, arguments, words, name)
        agent = seed.store.get_agent(chat)
        assert agent
        question = decisions.item(*outside_changes.question_of(card))
        with seed.store.connection() as conn:
            number = decisions.insert(conn, agent, [question], outside_changes.KIND, candidate=card)
            # Asked at the real time: a card of the scene's, days ago, would have run out.
            conn.execute("UPDATE decisions SET run_id = ? WHERE id = ?", (run, number))


def by_task(seed: Seed, folder: Path) -> None:
    """What screen 44 has besides `easy`: files not committed in your checkout, one of them applied
    from Invoice export to CSV, and in the worktrees of that chat and of Team seats on the billing
    page; and the worktree of Audit log for admins."""
    places = Path(seed.store.path).parent / "worktrees" / seed.project.name
    back = folder / "backend"
    repo.write(back, files.BY_TASK_YOURS)
    knowledge = ".knowledge/invoices.md"
    with seed.store.transaction() as conn:
        written = {f"backend/{knowledge}": copies.held(back / knowledge)}
        applied.note(conn, seed.project.name, "invoice-export", written)
    repo.write(places / "invoice-export" / "backend", files.BY_TASK_EXPORT)

    repo.write(places / "billing-seats" / "backend", files.BY_TASK_SEATS_MORE)

    audit, branch = places / "audit-log" / "backend", "orch/audit-log"
    start = repo.git(back, "rev-parse", "HEAD")
    repo.git(back, "worktree", "add", "-q", "-b", branch, str(audit), "HEAD")
    for n, subject in enumerate(files.BY_TASK_AUDIT):
        when = seed.now - timedelta(days=2, minutes=60 - n)
        repo.commit(audit, subject, {f"app/audit/step{n}.py": f"STEP = {n}\n"}, when, author="you")
    seed.repos("audit-log", branch, backend={"start": start, "added": 5, "removed": 0})


def commit_to(seed: Seed, folder: Path) -> None:
    """What screen 52 shows of your checkout: two files of frontend staged on release/2.5, and in
    backend a file changed on develop, which has two commits to push."""
    automation.change(seed.store, seed.project.name, preset="hands-on")
    when = seed.now - timedelta(hours=2)
    for name, branch in (("frontend", "release/2.5"), ("backend", "develop")):
        at = folder / name
        repo.git(at, "switch", "-q", "-c", branch)
        if name == "frontend":
            repo.commit(at, "Show the days left", files.COMMIT_TO_FRONTEND, when, author="you")
        repo.track(at, branch)
    for n, subject in enumerate(files.COMMIT_TO_BACKEND):
        change = {f"app/slow{n}.py": f"STEP = {n}\n"}
        repo.commit(folder / "backend", subject, change, when + timedelta(minutes=n), author="you")
    repo.write(folder / "frontend", files.COMMIT_TO_BANNER)
    repo.git(folder / "frontend", "add", *files.COMMIT_TO_BANNER)
    repo.write(folder / "backend", {"app/settings.py": files.BY_TASK_YOURS["app/settings.py"]})


def conflicts(seed: Seed, folder: Path) -> None:
    """What screen 47 has besides `easy`: main changed the same lines in both repositories, and is
    being merged into the branch of Invoice export to CSV; one file is resolved."""
    tree = Path(seed.store.path).parent / "worktrees" / seed.project.name / "invoice-export"
    changed = {"backend": files.CONFLICTS_BACKEND, "frontend": files.CONFLICTS_FRONTEND}
    for name, theirs in changed.items():
        when = seed.now - timedelta(minutes=30)
        repo.commit(folder / name, "Rename workspace to team", theirs, when, author="you")
        try:
            repo.git(tree / name, "merge", "--no-commit", "--no-ff", "main")
        except subprocess.CalledProcessError:
            continue  # it stopped at the conflicts
        raise AssertionError(f"nothing conflicts in {name}")
    repo.write(tree / "backend", {"app/csv.py": files.EASY_ROUTE["app/csv.py"]})
    repo.git(tree / "backend", "add", "app/csv.py")


def move(seed: Seed, folder: Path) -> None:
    """What screen 54 shows of Ethera (repo.move made its branches): it is worked hands-on, and Team seats
    on the billing page has made no commit yet."""
    automation.change(seed.store, seed.project.name, preset="hands-on")
    tree = Path(seed.store.path).parent / "worktrees" / seed.project.name / "billing-seats"
    repo.git(tree / "backend", "reset", "-q", "--hard", "main")
