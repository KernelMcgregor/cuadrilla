"""The demo's folders on disk: OpenTicker, a repo with the history and the chats' branches of the
design's Source control screen, and sales-forecast, a folder without Git (screen 10).

Every commit is dated from the demo's moment (`now`), so the graph reads "2h", "16m", "Sat" as
the images do. The chats' worktrees are where the design shows them, `.worktrees/<name>` in
the repo, with the changes of their diffs: committed where the design lists a commit,
uncommitted where an agent is still at work.
"""

from __future__ import annotations

import os
import subprocess
from datetime import datetime, timedelta
from pathlib import Path

from . import files


def git(cwd: Path, *args: str, when: datetime | None = None, author: str = "you") -> str:
    env = {
        **os.environ,
        "GIT_CONFIG_GLOBAL": os.devnull,
        "GIT_CONFIG_SYSTEM": os.devnull,
        "GIT_AUTHOR_NAME": author,
        "GIT_AUTHOR_EMAIL": f"{author.replace(' ', '-')}@example.com",
        "GIT_COMMITTER_NAME": author,
        "GIT_COMMITTER_EMAIL": f"{author.replace(' ', '-')}@example.com",
    }
    if when is not None:
        stamp = when.isoformat()
        env |= {"GIT_AUTHOR_DATE": stamp, "GIT_COMMITTER_DATE": stamp}
    done = subprocess.run(
        ["git", *args], cwd=cwd, env=env, capture_output=True, text=True, check=True
    )
    return done.stdout.strip()


def write(root: Path, tree: dict[str, str]) -> None:
    for path, text in tree.items():
        target = root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)


def commit(
    root: Path, message: str, tree: dict[str, str], when: datetime, author: str = "you"
) -> str:
    write(root, tree)
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", message, when=when, author=author)
    return git(root, "rev-parse", "HEAD")


def track(root: Path, branch: str, at: str = "HEAD") -> None:
    """The branch is on origin, there at commit `at`, and tracks it."""
    git(root, "update-ref", f"refs/remotes/origin/{branch}", at)
    git(root, "branch", "-q", f"--set-upstream-to=origin/{branch}", branch)


# The chats' branches: the branch, the worktree's name, and its commits (message, agent,
# minutes before now, the files they write), oldest first; then what is not committed yet.
BRANCHES: list[tuple[str, str, list[tuple[str, str, int, dict[str, str]]], dict[str, str]]] = [
    (
        "chat/espn-fix",
        "espn-fix",
        [
            ("espn: parse the new scoreboard shape", "worker 1", 40, files.ESPN_PARSE),
            ("espn: retry on 429", "worker 2", 22, files.ESPN_RETRY),
        ],
        {},
    ),
    (
        "chat/interrupt-queue",
        "interrupt-queue",
        [("plan: interruption queue", "lead", 31, files.INTERRUPT_PLAN)],
        {},
    ),
    (
        "chat/number-roll",
        "number-roll",
        [
            ("core: ScoreChanged event with kind", "core", 16, files.NUMBER_ROLL_CORE),
            ("renderer: NumberRoll with a Reduce Motion fade", "renderer", 8, files.NUMBER_ROLL_UI),
        ],
        files.NUMBER_ROLL_WORKING,
    ),
    (
        "chat/team-logos",
        "team-logos",
        [("Team logos in the score row", "lead", 70, files.TEAM_LOGOS)],
        {},
    ),
]


def openticker(root: Path, now: datetime, agents: dict[str, str], *, later: bool = False) -> Path:
    """The OpenTicker repo at `root`, with `origin/main` two commits behind `main`, and
    `agents` (its `.agents/` and `.knowledge/`) in its first commit. `later`: the agents still
    at work have finished, and committed what they were writing."""
    root.mkdir(parents=True)
    git(root, "init", "-q", "-b", "main")
    days = now - timedelta(days=2, hours=3)  # Saturday
    commit(root, "Release 0.2.0", files.BASE | agents, days)
    pushed = git(root, "rev-parse", "HEAD")
    commit(root, "Bump tauri to 2.4", files.TAURI_BUMP, now - timedelta(hours=5))
    commit(root, "Docs typo in README", files.README_FIX, now - timedelta(hours=2))
    git(root, "remote", "add", "origin", "git@github.com:openticker/openticker.git")
    track(root, "main", pushed)
    for branch, name, commits, working in BRANCHES:
        tree = root / ".worktrees" / name
        git(root, "worktree", "add", "-q", "-b", branch, str(tree), pushed)
        for message, agent, minutes, change in commits:
            commit(tree, message, change, now - timedelta(minutes=minutes), author=agent)
        if later and working:
            commit(
                tree,
                "renderer: wire NumberRoll into Ticker.ts, with tests",
                working,
                now,
                author="renderer",
            )
        else:
            write(tree, working)
    # Number roll's plan is handed over, not one of the files the design counts.
    (root / ".git" / "info" / "exclude").write_text(".worktrees/\n.agents/tasks/number-roll/\n")
    return root


def sales_forecast(root: Path, now: datetime) -> Path:
    """The folder without Git of screen 10: a notebook and its features."""
    write(root, files.SALES_FORECAST)
    stamp = (now - timedelta(days=3)).timestamp()
    for path in root.rglob("*"):
        os.utime(path, (stamp, stamp))
    return root


def alphalox(root: Path, now: datetime) -> Path:
    """AlphaLox, a folder that is no repo itself, holding two, as screen 29 shows them:
    `frontend` on main, one commit to push, a staged change, a changed file and a new one;
    `backend` on feat/auth, up to date."""
    front, back = root / "frontend", root / "backend"
    for each in (front, back):
        each.mkdir(parents=True)
        git(each, "init", "-q", "-b", "main")
    commit(front, "Start", files.FRONTEND, now - timedelta(days=12))
    git(front, "remote", "add", "origin", "git@github.com:alphalox/frontend.git")
    track(front, "main")
    _served(front, "alphalox")
    commit(front, "Login page copy", {"README.md": "# frontend\n"}, now - timedelta(hours=3))
    write(front, {"src/api/client.ts": files.CLIENT_TS_STAGED})
    git(front, "add", "src/api/client.ts")
    write(
        front,
        {
            "src/pages/Login.tsx": files.LOGIN_TSX_CHANGED,
            "src/hooks/usePasskey.ts": files.USE_PASSKEY_TS,
        },
    )
    commit(back, "Start", files.BACKEND, now - timedelta(days=12))
    git(back, "remote", "add", "origin", "git@github.com:alphalox/backend.git")
    git(back, "switch", "-q", "-c", "feat/auth")
    commit(back, "auth: module", files.BACKEND_AUTH, now - timedelta(days=1))
    track(back, "feat/auth")
    _served(back, "alphalox")
    return root


def workspace(folder: Path, root: Path, branch: str) -> dict[str, str]:
    """The worktree of each of the folder's two repos in the workspace `root`, on `branch`: {name: the
    commit it starts at}."""
    starts = {}
    for name in ("backend", "frontend"):
        starts[name] = git(folder / name, "rev-parse", "HEAD")
        git(folder / name, "worktree", "add", "-q", "-b", branch, str(root / name), "HEAD")
    return starts


def _served(each: Path, owner: str, theirs: datetime | None = None) -> None:
    """Has the repository's GitHub answer from this machine, over git's own ssh command, for Land:
    the same commits, and one that someone else pushed to main at `theirs`."""
    hub = each.parent.parent.parent.parent / "hub"
    bare = hub / owner / f"{each.name}.git"
    git(each, "clone", "-q", "--bare", str(each), str(bare))
    if theirs is not None:
        other = hub / f"{each.name}-theirs"
        git(each, "clone", "-q", str(bare), str(other))
        commit(other, "Note the office hours", {"HOURS.md": "9 to 5.\n"}, theirs)
        git(other, "push", "-q", "origin", "main")
    ssh = hub / "ssh"
    ssh.write_text(f'#!/bin/sh\nfor last; do :; done\ncd "{hub}" && eval "git ${{last#git-}}"\n')
    ssh.chmod(0o755)
    git(each, "config", "core.sshCommand", f"'{ssh}'")
    git(each, "config", "ssh.variant", "simple")


def ethera(root: Path, now: datetime, *, easy: bool = False) -> Path:
    """Ethera, a folder of two repos, backend and frontend, each on main and pushed. `easy`: with
    the files of the screens that are easy to follow (41 to 47)."""
    back = files.EASY_BACKEND if easy else files.ETHERA_BACKEND
    front = files.EASY_FRONTEND if easy else files.ETHERA_FRONTEND
    for name, tree in (("backend", back), ("frontend", front)):
        each = root / name
        each.mkdir(parents=True)
        git(each, "init", "-q", "-b", "main")
        if easy:  # the owner's own commits (screen 45)
            git(each, "config", "user.email", "you@example.com")
            commit(each, "Release 2.4.0", tree, now - timedelta(days=7))
            retries = {"RETRIES.md": "Webhooks are sent again for a day.\n"}
            commit(each, "Stripe webhook retries", retries, now - timedelta(days=5, hours=22))
            team = {"TEAM.md": "A workspace is now a team.\n"}
            commit(each, "Rename workspace to team", team, now - timedelta(days=4))
        else:
            commit(each, "Start", tree, now - timedelta(days=12))
        git(each, "remote", "add", "origin", f"git@github.com:ethera/{name}.git")
        track(each, "main")
        if easy:
            _served(each, "ethera", now - timedelta(hours=3))
    return root


# What develop has that main has not, before a release (screen 53): its commits, the oldest first,
# and how many files each of them adds.
RELEASE = {
    "backend": [
        ("Add GET /invoices/export.csv", 3),
        ("Test the export route", 1),
        ("Stream large exports", 2),
        ("Limit an export to 50,000 rows", 1),
        ("Name the file after the filters", 2),
        ("Log who exported what", 2),
        ("Document the export route", 1),
    ],
    "frontend": [
        ("Add the Export CSV button", 2),
        ("Wrap the trial banner on small screens", 2),
        ("Pass the list filters to the export", 2),
        ("Say when an export is empty", 1),
        ("Disable the button while it runs", 1),
        ("Test the button", 2),
        ("Show the export's progress", 2),
        ("Keep the filters after an export", 1),
        ("Tidy the toolbar", 2),
    ],
    "admin": [],
}


def release(root: Path, now: datetime) -> None:
    """Ethera before a release (screen 53): a third repo, admin; each on develop, which is pushed
    and ahead of main in backend and frontend; and changes not committed in those two."""
    admin = root / "admin"
    admin.mkdir()
    git(admin, "init", "-q", "-b", "main")
    commit(admin, "Start", {"README.md": "# admin\n"}, now - timedelta(days=12))
    git(admin, "remote", "add", "origin", "git@github.com:ethera/admin.git")
    track(admin, "main")
    for name, commits in RELEASE.items():
        each = root / name
        git(each, "remote", "set-head", "origin", "main")
        git(each, "switch", "-q", "-c", "develop")
        for n, (subject, count) in enumerate(commits):
            tree = {f"release/part{n}_{m}.md": f"{subject}, {m}.\n" for m in range(count)}
            if n == len(commits) - 1:  # one of its files is changed since
                tree.popitem()
                tree |= files.RELEASE_LAST[name]
            commit(each, subject, tree, now - timedelta(days=2, minutes=60 - n))
        track(each, "develop")
        _served(each, "ethera")
    for name, tree in files.RELEASE_CHANGED.items():
        write(root / name, tree)
    git(root / "frontend", "add", "-A")


def move(root: Path, now: datetime) -> None:
    """Ethera with branches to move work between (screen 54): in each repo develop, the default
    branch, one commit ahead of main, and release/2.5 from it; develop is checked out."""
    for name in ("backend", "frontend"):
        each = root / name
        git(each, "switch", "-q", "-c", "develop")
        banner = {"docs/banner.md": "The trial banner wraps on small screens.\n"}
        day = now.replace(hour=0, minute=0)
        subject = "Wrap the trial banner on small screens"
        commit(each, subject, banner, day + timedelta(hours=11, minutes=2))
        track(each, "develop")
        git(each, "remote", "set-head", "origin", "develop")
        git(each, "switch", "-q", "-c", "release/2.5")
        bump = {"VERSION": "2.5.0\n"}
        commit(each, "Bump the version to 2.5.0", bump, day + timedelta(hours=12, minutes=40))
        git(each, "switch", "-q", "develop")
