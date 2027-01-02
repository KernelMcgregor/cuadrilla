"""The demo project of docs/design/: OpenTicker, its chats and agents, issues, workflows, memory
and spend, made in a temporary folder for the screenshot check (`pnpm shots`,
apps/desktop/shots/). Test code: it is never shipped.

`build(dir, scene, theme)` makes, under `dir`:
- `user/`, the HOME the app runs with, so that paths read `~/src/openticker` as in the images:
  `user/src/openticker` (the repo, repo.py), `user/src/sales-forecast` (a folder without Git),
  `user/src/my-app` and `user/src/openfleet` (the welcome screen's other recent folders), and
  `user/.agents` (the user's agents home, agents.py);
- `home/`, the service's ORCH_HOME: orch.db with the scene's state (state.py) and the desktop's
  own files (desktop.py);
- `bin/`, the programs to put first on PATH; `recordings.json`, what GitHub and Linear answer
  (forge.py); `site/`, the page the Preview tab shows, which the shots serve.

Every time is relative to the demo's moment, `moment()`: the latest Monday, 14:24 UTC. The shots
fix the app's clock to it, so "now", "12m" and "14:02" read as in the images; it stays within a
week of the real clock, which the service's own idle rules read.

The scenes (apps/desktop/shots/screens.ts): `main`, OpenTicker as most screens show it; `later`,
the same once Number roll has finished and opened #68 (screen 9); `empty`, the same with nothing
learned, spent or tracked (screens 26 to 28); `no-git`, the sales-forecast folder (screen 10);
`two-repos`, AlphaLox, a folder of two repos (screens 29 and 30); `hands-on`, Ethera, a folder of
two repos that you run and commit yourself (screens 33 and 34), with skills, hooks and MCP servers (screens
36 to 38, ethera.py); `easy`, Ethera again, where the same chat was worked by four agents who
committed it (screens 41 to 47); `easy-working`, that chat while one of them still works (screen
42); `by-task`, `easy` with files not committed, in your checkout and in the chats' worktrees
(screen 44); `commit-to`, `easy` with your checkout on other branches, staged in one repository and
with commits to push in the other (screen 52); `conflicts`, `easy` once main has changed the same lines and its merge into the chat's
branch stopped (screen 47); `release`, Ethera with a third repo and a develop that is ahead of main
(screen 53); `quick-action`, that folder where you asked a chat for its pull requests (screen 56);
`outside-change`, Ethera where a chat asks for two changes outside the code (screen 64);
`move`, `easy` with a develop that chats start from and a release/2.5, so that there are branches to
move work between (screen 54); `diagram-plan` and `diagram-changed`, the chat of `easy` while its plan
waits for you and once it is done, with their diagrams (screens 57 and 58, diagram.py); `diagram-map`, the map of Ethera (screen 59);
`setup`, that folder where the copy of a new chat could not be set up (screens 68 and 69); `welcome`, no folder open (screen 21).
"""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from agentd import branch_flow
from agentd.models import Project

from . import agents, desktop, diagram, ethera, forge, repo, scenes
from .state import Seed, database


def moment(real: datetime | None = None) -> datetime:
    """The latest Monday at 14:24 UTC, at or before `real` (now)."""
    real = real or datetime.now(UTC)
    day = real.replace(hour=14, minute=24, second=0, microsecond=0)
    day -= timedelta(days=day.weekday())
    return day if day <= real else day - timedelta(days=7)


SCENES = (
    "main",
    "later",
    "empty",
    "no-git",
    "two-repos",
    "hands-on",
    "easy",
    "easy-working",
    "by-task",
    "commit-to",
    "conflicts",
    "release",
    "move",
    "quick-action",
    "outside-change",
    "issue-draft",
    "diagram-plan",
    "diagram-changed",
    "diagram-map",
    "setup",
    "welcome",
)


def build(dir_: Path, scene: str, theme: str, now: datetime | None = None) -> dict[str, Any]:
    """Makes the scene under `dir_`; what the shots need to launch the app on it."""
    if scene not in SCENES:
        raise ValueError(f"no scene {scene!r}: {', '.join(SCENES)}")
    now = now or moment()
    if scene == "two-repos":  # that design's own moment: a Friday morning
        now = now.replace(hour=9, minute=33) - timedelta(days=3)
    is_easy = scene in (
        "easy",
        "easy-working",
        "by-task",
        "commit-to",
        "conflicts",
        "move",
        "diagram-plan",
        "diagram-changed",
        "diagram-map",
    )
    if is_easy:  # a Friday, an hour after the chat's work ended at 13:40
        now = now.replace(hour=14, minute=45) - timedelta(days=3)
    if scene == "easy-working":  # the same day, before it ended
        now = now.replace(hour=13, minute=28)
    if scene in ("quick-action", "outside-change"):  # just after you asked
        now = now.replace(hour=14, minute=2, second=30)
    if scene == "issue-draft":
        now = now.replace(hour=14, minute=10, second=30)
    user, home, bin_ = dir_ / "user", dir_ / "home", dir_ / "bin"
    src = user / "src"
    openticker = repo.openticker(
        src / "openticker", now, agents.project(now) | ethera.RELEASE_SKILL, later=scene == "later"
    )
    sales = repo.sales_forecast(src / "sales-forecast", now)
    alphalox = repo.alphalox(src / "AlphaLox", now)
    hands_on = repo.ethera(src / "Ethera", now, easy=is_easy)
    if scene == "hands-on":
        ethera.write_files(hands_on, user)
    if scene in ("release", "quick-action"):
        repo.release(hands_on, now)
    if scene == "move":  # first: its chats start from develop
        repo.move(hands_on, now)
    for other in ("my-app", "openfleet"):
        (src / other).mkdir(parents=True)
    agents.user(user / ".agents")
    desktop.shell(user)
    page = desktop.site(dir_ / "site")
    desktop.programs(bin_, page)
    if not scene.startswith("diagram-"):  # they draw
        desktop.capabilities(home)

    store = database(home)
    # Finished workers stay, whatever the real clock says; and no notice reaches the desktop,
    # besides the ORCH_DESKTOP_NOTIFICATIONS=off that the shots launch the app with.
    store.set_settings(
        "",
        {
            "archive_after_hours": 24 * 365,
            "desktop_notifications": False,
            "weekly_limit_usd": 30,
            "lead": {"claude": {"model": "opus", "effort": "high"}},
        },
    )
    folder: Path | None
    pulls: dict[str, tuple[str, str, str]] = {}
    if scene == "no-git":
        project = Project("sales-forecast", str(sales), "", "claude", ts_ago(now, 60 * 24 * 3))
        store.add_project(project)
        scenes.no_git(Seed(store, project, now), sales)
        folder = sales
    elif scene == "two-repos":
        project = Project("AlphaLox", str(alphalox), "", "claude", ts_ago(now, 60 * 24 * 12))
        store.add_project(project)
        scenes.two_repos(Seed(store, project, now), alphalox)
        folder = alphalox
    elif scene in ("hands-on", "release"):
        project = Project("Ethera", str(hands_on), "", "claude", ts_ago(now, 60 * 24 * 12))
        store.add_project(project)
        scenes.hands_on(Seed(store, project, now), hands_on)
        if scene == "release":  # without the button in the top bar, which the design lacks
            for name in repo.RELEASE:
                branch_flow.choose(
                    store, project.name, name, {"work_branch": "develop", "release_branch": "main"}
                )
            branch_flow.set_options(store, project.name, button=False)
        folder = hands_on
    elif scene == "quick-action":
        project = Project("Ethera", str(hands_on), "", "claude", ts_ago(now, 60 * 24 * 12))
        store.add_project(project)
        scenes.quick_action(Seed(store, project, now), hands_on)
        folder = hands_on
    elif scene == "outside-change":
        project = Project("Ethera", str(hands_on), "", "claude", ts_ago(now, 60 * 24 * 12))
        store.add_project(project)
        scenes.outside_change(Seed(store, project, now), hands_on)
        folder = hands_on
    elif scene == "issue-draft":
        project = Project("Ethera", str(hands_on), "", "claude", ts_ago(now, 60 * 24 * 12))
        store.add_project(project)
        scenes.issue_draft(Seed(store, project, now))
        folder = hands_on
    elif scene == "setup":
        project = Project("Ethera", str(hands_on), "", "claude", ts_ago(now, 60 * 24 * 12))
        store.add_project(project)
        scenes.setup(Seed(store, project, now), hands_on)
        folder = hands_on
    elif is_easy:
        project = Project("Ethera", str(hands_on), "", "claude", ts_ago(now, 60 * 24 * 12))
        store.add_project(project)
        seed = Seed(store, project, now)
        if scene == "diagram-plan":
            diagram.plan(seed, hands_on)
        elif scene == "diagram-changed":
            diagram.changed(seed, hands_on)
        elif scene == "diagram-map":
            for name in ("backend", "frontend"):  # the chats started from main
                repo.git(hands_on / name, "switch", "-q", "-c", "develop")
            diagram.project_map(seed, hands_on)
        else:
            scenes.easy(seed, hands_on, working=scene == "easy-working")
        if scene == "by-task":
            scenes.by_task(seed, hands_on)
        if scene == "commit-to":
            scenes.commit_to(seed, hands_on)
        if scene == "move":
            scenes.move(seed, hands_on)
        if scene == "conflicts":
            scenes.conflicts(seed, hands_on)
        folder = hands_on
    else:
        project = Project(
            "OpenTicker", str(openticker), "main", "claude", ts_ago(now, 60 * 24 * 30)
        )
        store.add_project(project)
        seed = Seed(store, project, now)
        pulls = scenes.openticker(seed, openticker, later=scene == "later")
        if scene == "empty":
            scenes.empty(seed, openticker)
            pulls = {}
        folder = None if scene == "welcome" else openticker
    recent = {
        openticker: now,
        src / "my-app": now - timedelta(days=1),
        src / "openfleet": now - timedelta(days=3),
    }
    desktop.files(home, theme, recent, openticker, linear=scene != "empty")
    desktop.gh(bin_, pulls, drafts=scene == "easy")
    recordings = dir_ / "recordings.json"
    recordings.write_text(
        json.dumps({"github": forge.github(now, pulls), "gitlab": [], "linear": forge.linear(now)})
    )
    return {
        "home": str(home),
        "user": str(user),
        "folder": None if folder is None else str(folder),
        "now": now.isoformat(),
        "bin": str(bin_),
        "env": {
            "ORCH_AGENTS_HOME": str(user / ".agents"),
            "OPENFLEET_FORGE_RECORDINGS": str(recordings),
        },
    }


def ts_ago(now: datetime, minutes: float) -> str:
    return (now - timedelta(minutes=minutes)).isoformat(timespec="seconds")
