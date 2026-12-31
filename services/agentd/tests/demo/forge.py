"""What GitHub and Linear answer in the demo: the recordings the desktop app reads under
`OPENFLEET_FORGE_RECORDINGS` (apps/desktop/src/main/recordedForge.ts), in the shape of
packages/forge/test/fake-fetch.ts. OpenTicker's issues (screens 2, 17, 18), and the pull
requests of its chats: #66 Team logos, #67 ESPN adapter and, later, #68 Number roll with its
GitHub and CodeRabbit comments (screen 9).
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

OWNER, NAME = "openticker", "openticker"
REPO = f"/repos/{OWNER}/{NAME}"
WEB = f"https://github.com/{OWNER}/{NAME}"
PAGE = {"per_page": "100"}
# AlphaLox's two, on GitHub without issues, and their open pull requests (screens 29 and 30):
# (number, title, branch, days ago).
ALPHALOX = {
    "alphalox/frontend": [
        (12, "Dark mode for settings", "chat/dark-settings", 1),
        (31, "Move to pnpm", "chat/pnpm", 2),
    ],
    "alphalox/backend": [(8, "Move to pnpm", "chat/pnpm", 2)],
}


def user(login: str, kind: str = "User", id_: int = 1001) -> dict[str, Any]:
    base = "https://github.com/apps" if kind == "Bot" else "https://github.com"
    return {
        "login": login,
        "id": id_,
        "type": kind,
        "html_url": f"{base}/{login.removesuffix('[bot]')}",
    }


def stamp(when: datetime) -> str:
    return when.strftime("%Y-%m-%dT%H:%M:%SZ")


# GitHub issues: (number, title, labels, days ago, body).
ISSUES = [
    (
        70,
        "Prices flash on reconnect",
        ["bug", "wave: 3"],
        2,
        "When the socket reconnects, every price row repaints white for one frame. Expected: rows "
        "keep their last value until fresh data arrives.",
    ),
    (62, "Interruption queue for big moves", ["feature"], 6, "Show a big move once, prominently."),
    (64, "Team logos in the score row", ["feature"], 5, "Logos next to each score."),
    (
        73,
        "Docs: explain the market config",
        ["docs"],
        1,
        "What each field of market.config.ts does.",
    ),
    (58, "Crypto prices round to two places", ["bug"], 9, "BTC shows 98,412.5."),
    (59, "Pause the ticker on battery saver", ["feature"], 9, "Fewer updates on battery."),
    (60, "Settings: choose followed teams", ["feature"], 8, "Pick the teams to follow."),
    (65, "Tooltip shows stale time", ["bug"], 4, "The tooltip keeps the first tick's time."),
    (71, "Keyboard shortcut to hide the ticker", ["feature"], 2, "A global shortcut."),
]


# The Project whose Status field is the issues' status: its options, and each issue's.
PROJECT, STATUS = "PVT_demo", "PVTSSF_demo"
OPTIONS = ("Triage", "Ready", "In progress", "In review", "Done")
STATUSES = {62: "Ready", 73: "Ready", 64: "In review", 57: "Done", 61: "Done"}
# The issues the design's list starts with were the last to change, in its order: hours ago.
CHANGED: dict[int | str, int] = {70: 1, "OT-42": 2, 62: 3, "OT-47": 5, 73: 6}
MINE: tuple[int | str, ...] = (62, 58, 65, "OT-42", "OT-47")


def issue(number: int, title: str, labels: list[str], when: datetime, body: str) -> dict[str, Any]:
    return {
        "id": 3_000_000_000 + number,
        "node_id": f"I_demo{number}",
        "number": number,
        "title": title,
        "body": body,
        "state": "open",
        "user": user("sam", id_=1002),
        "labels": [{"id": i, "name": name, "color": "ededed"} for i, name in enumerate(labels, 1)],
        "assignees": [user("you")] if number in MINE else [],
        "milestone": None,
        "sub_issues_summary": {"total": 4, "completed": 1} if number == 62 else None,
        "created_at": stamp(when),
        "updated_at": stamp(when),
        "html_url": f"{WEB}/issues/{number}",
    }


# Closed GitHub issues: (number, title, days ago).
CLOSED = [(61, "Docs typo in README", 0), (57, "Ticker flickers on resize", 8)]


def closed(number: int, title: str, when: datetime) -> dict[str, Any]:
    return {
        **issue(number, title, [], when, title + "."),
        "state": "closed",
        "closed_at": stamp(when),
    }


# The chats' pull requests: (number, title, branch, minutes ago).
PULLS = {
    "team-logos": (66, "Team logos in the score row", "chat/team-logos", 70),
    "espn-fix": (67, "Fix ESPN adapter", "chat/espn-fix", 20),
    "number-roll": (68, "Number roll for scores and prices", "chat/number-roll", 2),
}


# Those a reviewer approved, once every check had ended (screen 16).
APPROVED = (66,)


def decisions(numbers: list[int]) -> dict[str, Any]:
    nodes = [
        {
            "number": number,
            "reviewDecision": "APPROVED" if number in APPROVED else None,
            "latestOpinionatedReviews": {"nodes": []},
        }
        for number in numbers
    ]
    return {
        "method": "POST",
        "path": "/graphql",
        "operation": "ReviewDecisions",
        "body": {"variables": {"owner": OWNER, "name": NAME}},
        "response": {"data": {"repository": {"pullRequests": {"nodes": nodes}}}},
    }


def pull(
    number: int,
    title: str,
    branch: str,
    sha: str,
    base: str,
    when: datetime,
    repo: str = f"{OWNER}/{NAME}",
) -> dict[str, Any]:
    return {
        "id": 4_000_000_000 + number,
        "number": number,
        "title": title,
        "body": "Closes #64, OT-42." if number == 68 else "Closes #62.",
        "state": "open",
        "draft": False,
        "merged": False,
        "merged_at": None,
        "user": user("you"),
        "head": {"ref": branch, "sha": sha, "repo": {"id": 600, "full_name": repo}},
        "base": {"ref": "main", "sha": base, "repo": {"id": 600, "full_name": repo}},
        "labels": [],
        "assignees": [],
        "requested_reviewers": [],
        "created_at": stamp(when),
        "updated_at": stamp(when),
        "html_url": f"https://github.com/{repo}/pull/{number}",
    }


def checks(sha: str, when: datetime, ended: bool = False) -> dict[str, Any]:
    runs = [("lint and format", 32), ("tests · ubuntu", 190), ("desktop tests", 124)]
    check_runs = [
        {
            "id": 60_000_000 + i,
            "name": name,
            "status": "completed",
            "conclusion": "success",
            "head_sha": sha,
            "html_url": f"{WEB}/actions/runs/700/job/{60_000_000 + i}",
            "started_at": stamp(when),
            "completed_at": stamp(when + timedelta(seconds=seconds)),
            "app": {"slug": "github-actions"},
        }
        for i, (name, seconds) in enumerate(runs, 1)
    ]
    if ended:
        return {"total_count": len(check_runs), "check_runs": check_runs}
    check_runs.append(
        {
            "id": 60_000_009,
            "name": "tests · macOS",
            "status": "queued",
            "conclusion": None,
            "head_sha": sha,
            "html_url": f"{WEB}/actions/runs/700/job/60000009",
            "started_at": None,
            "completed_at": None,
            "output": {"title": "only for main"},
            "app": {"slug": "github-actions"},
        }
    )
    return {"total_count": len(check_runs), "check_runs": check_runs}


def statuses(sha: str, when: datetime, suggestions: int) -> dict[str, Any]:
    """CodeRabbit's own word on the commit, where it made any suggestion."""
    said = {
        "id": 80_000_001,
        "context": "CodeRabbit",
        "state": "success",
        "description": f"{suggestions} suggestion",
        "target_url": None,
        "created_at": stamp(when),
        "updated_at": stamp(when),
    }
    found = [said] if suggestions else []
    return {"state": "success", "sha": sha, "total_count": len(found), "statuses": found}


def threads(number: int, sha: str, base: str, when: datetime) -> dict[str, Any]:
    nodes = []
    if number == 68:
        nodes.append(
            {
                "id": "PRRT_demo68a",
                "isResolved": False,
                "isOutdated": False,
                "path": "packages/core/src/NumberRoll.ts",
                "line": 16,
                "originalLine": 16,
                "diffSide": "RIGHT",
                "comments": {
                    "nodes": [
                        {
                            "id": "PRRC_demo68a",
                            "body": "Prices show cents, so a width of 7 cuts off `98,412.50`. "
                            "Suggested change:\n\n```suggestion\n  return kind === 'price' ? 9 : 3;\n```",
                            "createdAt": stamp(when),
                            "url": f"{WEB}/pull/68#discussion_r1",
                            "author": {
                                "__typename": "Bot",
                                "login": "coderabbitai",
                                "url": "https://github.com/apps/coderabbitai",
                            },
                            "originalCommit": {"oid": sha},
                            "authorAssociation": "NONE",
                        }
                    ]
                },
            }
        )
    return {
        "data": {
            "repository": {
                "pullRequest": {
                    "baseRefOid": base,
                    "headRefOid": sha,
                    "reviewThreads": {
                        "pageInfo": {"hasNextPage": False, "endCursor": None},
                        "nodes": nodes,
                    },
                }
            }
        }
    }


def pull_recordings(
    key: str, sha: str, base: str, diff: str, now: datetime
) -> list[dict[str, Any]]:
    number, title, branch, ago = PULLS[key]
    when = now - timedelta(minutes=ago)
    comments = (
        [
            {
                "id": 6801,
                "body": "Looks good. Can the roll skip when the tab is in the background?",
                "user": user("sam", id_=1002),
                "author_association": "MEMBER",
                "created_at": stamp(when),
                "updated_at": stamp(when),
                "html_url": f"{WEB}/pull/68#issuecomment-6801",
            }
        ]
        if number == 68
        else []
    )
    return [
        {
            "method": "GET",
            "path": f"{REPO}/pulls",
            "query": {"state": "all", "head": f"{OWNER}:{branch}", **PAGE},
            "response": [pull(number, title, branch, sha, base, when)],
        },
        {
            "method": "GET",
            "path": f"{REPO}/pulls/{number}",
            "accept": "application/vnd.github.v3.diff",
            "contentType": "application/vnd.github.v3.diff; charset=utf-8",
            "response": diff,
        },
        {
            "method": "POST",
            "path": "/graphql",
            "operation": "ReviewThreads",
            "body": {"variables": {"owner": OWNER, "name": NAME, "number": number}},
            "response": threads(number, sha, base, when),
        },
        {
            "method": "GET",
            "path": f"{REPO}/commits/{sha}/check-runs",
            "query": PAGE,
            "response": checks(sha, when, ended=number in APPROVED),
        },
        {
            "method": "GET",
            "path": f"{REPO}/commits/{sha}/status",
            "query": PAGE,
            "response": statuses(sha, when, 1 if number == 68 else 0),
        },
        {
            "method": "GET",
            "path": f"{REPO}/issues/{number}/comments",
            "query": PAGE,
            "response": comments,
        },
        {"method": "GET", "path": f"{REPO}/pulls/{number}/reviews", "query": PAGE, "response": []},
    ]


def project(now: datetime) -> list[dict[str, Any]]:
    """The Project's Status field, asked for with the statuses and again with the issues, and its
    items."""
    field = {
        "id": STATUS,
        "name": "Status",
        "options": [{"id": f"option-{i}", "name": name} for i, name in enumerate(OPTIONS)],
    }
    numbers = [number for number, *_ in ISSUES] + [number for number, *_ in CLOSED]
    items = [
        {
            "content": {"number": number, "repository": {"nameWithOwner": f"{OWNER}/{NAME}"}},
            "fieldValueByName": {"name": STATUSES.get(number, "Triage")},
        }
        for number in numbers
    ]
    page = {"hasNextPage": False, "endCursor": None}
    ask = {"method": "POST", "path": "/graphql"}
    return [
        *({**ask, "operation": "StatusField", "response": {"data": {"node": field}}},) * 2,
        {
            **ask,
            "operation": "ProjectItems",
            "response": {"data": {"node": {"items": {"pageInfo": page, "nodes": items}}}},
        },
        *moved(ask, field, now),
    ]


def moved(ask: dict[str, Any], field: dict[str, Any], now: datetime) -> list[dict[str, Any]]:
    """#70 goes to In progress (screen 18): its item in the Project, the change, and the issue."""
    number, title, labels, ago, body = ISSUES[0]
    item = {"id": "PVTI_demo70", "project": {"id": PROJECT}, "fieldValueByName": {"name": "Triage"}}
    found = {"id": f"I_demo{number}", "projectItems": {"nodes": [item]}}
    changed = {"updateProjectV2ItemFieldValue": {"projectV2Item": {"id": item["id"]}}}
    return [
        {**ask, "operation": "StatusField", "response": {"data": {"node": field}}},
        {
            **ask,
            "operation": "IssueItem",
            "response": {"data": {"repository": {"issue": found}}},
        },
        {**ask, "operation": "SetStatus", "response": {"data": changed}},
        {
            "method": "GET",
            "path": f"{REPO}/issues/{number}",
            "response": {
                **issue(number, title, labels, now - timedelta(days=ago), body),
                "updated_at": stamp(now),
            },
        },
    ]


def github(now: datetime, pulls: dict[str, tuple[str, str, str]]) -> list[dict[str, Any]]:
    """GitHub's recordings; `pulls` maps a chat's key in PULLS to its head and base commits and
    its diff, for the pull requests open at the scene's moment."""
    issues = [
        {
            **issue(n, t, labels, now - timedelta(days=ago), body),
            "updated_at": stamp(now - timedelta(hours=CHANGED.get(n, ago * 24))),
        }
        for n, t, labels, ago, body in ISSUES
    ]
    out: list[dict[str, Any]] = [
        # The tracker's pages (packages/forge/src/issues/github.ts): the open issues by creation,
        # then the latest closed ones.
        {
            "method": "GET",
            "path": f"{REPO}/issues",
            "query": {"state": "open", "sort": "created", "page": "1", **PAGE},
            "response": issues,
        },
        {
            "method": "GET",
            "path": f"{REPO}/issues",
            "query": {"state": "closed", "sort": "updated", "page": "1", **PAGE},
            "response": [
                closed(number, title, now - timedelta(days=ago)) for number, title, ago in CLOSED
            ],
        },
        {"method": "GET", "path": "/user", "response": {**user("you"), "name": "You"}},
        *project(now),
        *(
            {
                "method": "GET",
                "path": f"{REPO}/issues/{number}/dependencies/blocked_by",
                "query": PAGE,
                "response": [],
            }
            for number, *_ in ISSUES
        ),
        *(  # Ethera's repos have none open
            {
                "method": "GET",
                "path": f"/repos/ethera/{name}/pulls",
                "query": {"state": "open", **PAGE},
                "response": [],
            }
            for name in ("backend", "frontend", "admin")
        ),
        {
            "method": "GET",
            "path": f"{REPO}/pulls",
            "query": {"state": "open", **PAGE},
            "response": [
                pull(
                    PULLS[key][0],
                    PULLS[key][1],
                    PULLS[key][2],
                    sha,
                    base,
                    now - timedelta(minutes=PULLS[key][3]),
                )
                for key, (sha, base, _) in pulls.items()
            ],
        },
    ]
    out.append(decisions([PULLS[key][0] for key in pulls]))
    out += [
        {
            "method": "GET",
            "path": f"/repos/{name}/{what}",
            "query": {"state": state, **query, **PAGE},
            "response": [],
        }
        for name in ALPHALOX
        for what, state, query in (
            ("issues", "open", {"sort": "created", "page": "1"}),
            ("issues", "closed", {"sort": "updated", "page": "1"}),
        )
    ]
    out += [
        {
            "method": "GET",
            "path": f"/repos/{name}/pulls",
            "query": {"state": "open", **PAGE},
            "response": [
                pull(number, title, branch, "a" * 40, "b" * 40, now - timedelta(days=ago), name)
                for number, title, branch, ago in opened
            ],
        }
        for name, opened in ALPHALOX.items()
    ]
    for key, (sha, base, diff) in pulls.items():
        out += pull_recordings(key, sha, base, diff, now)
    return out


# Linear issues of team OT: (identifier, title, state, days ago).
LINEAR = [
    ("OT-42", "Team logos in the score row", "In QA", 5),
    ("OT-47", "Ticker stalls after sleep on macOS", "Started", 3),
    ("OT-39", "Score feed for the NHL", "Backlog", 12),
    ("OT-44", "Rows jump when a logo loads", "Unstarted", 4),
    ("OT-45", "Price colours for colour-blind users", "Needs design", 4),
    ("OT-48", "Show the market's time zone", "Triage", 1),
]
# Team OT's workflow states: (name, type), in Linear's order.
STATES = [
    ("Triage", "triage"),
    ("Backlog", "backlog"),
    ("Unstarted", "unstarted"),
    ("Needs design", "unstarted"),
    ("Started", "started"),
    ("Interviewed", "started"),
    ("In QA", "started"),
    ("Completed", "completed"),
    ("Canceled", "canceled"),
]
DONE = ["completed", "canceled"]


def linear(now: datetime) -> list[dict[str, Any]]:
    """Linear's recordings, as packages/forge/src/issues/linear.ts asks: the team's states, its
    open issues, its closed ones, and who is signed in."""
    kinds = dict(STATES)
    nodes = [
        {
            "identifier": key,
            "title": title,
            "description": title + ".",
            "url": f"https://linear.app/openticker/issue/{key}",
            "createdAt": (now - timedelta(days=ago)).strftime("%Y-%m-%dT%H:%M:%S.000Z"),
            "updatedAt": (now - timedelta(hours=CHANGED.get(key, ago * 24))).strftime(
                "%Y-%m-%dT%H:%M:%S.000Z"
            ),
            "team": {"key": "OT"},
            "state": {"name": state, "type": kinds[state]},
            "assignee": {"displayName": "you"} if key in MINE else None,
            "labels": {"nodes": []},
            "projectMilestone": None,
            "parent": None,
            "children": {
                "nodes": [{"state": {"type": "completed"}}] * 2
                if key == "OT-42"
                else [{"state": {"type": "backlog"}}] * 2
                if key == "OT-47"
                else []
            },
            "attachments": {"nodes": []},
        }
        for key, title, state, ago in LINEAR
    ]
    team = {"team": {"key": {"eq": "OT"}}}
    page = {"hasNextPage": False, "endCursor": None}
    return [
        {
            "method": "POST",
            "path": "",
            "operation": "TeamStates",
            "body": {"variables": {"key": "OT"}},
            "response": {
                "data": {
                    "teams": {
                        "nodes": [
                            {
                                "id": "team-ot",
                                "states": {
                                    "nodes": [
                                        {
                                            "id": f"state-{i}",
                                            "name": name,
                                            "type": kind,
                                            "position": i,
                                        }
                                        for i, (name, kind) in enumerate(STATES)
                                    ]
                                },
                            }
                        ]
                    }
                }
            },
        },
        {
            "method": "POST",
            "path": "",
            "operation": "TeamIssues",
            "body": {
                "variables": {
                    "filter": {**team, "state": {"type": {"nin": DONE}}},
                    "orderBy": "createdAt",
                }
            },
            "response": {"data": {"issues": {"nodes": nodes, "pageInfo": page}}},
        },
        {
            "method": "POST",
            "path": "",
            "operation": "TeamIssues",
            "body": {
                "variables": {
                    "filter": {**team, "state": {"type": {"in": DONE}}},
                    "orderBy": "updatedAt",
                }
            },
            "response": {"data": {"issues": {"nodes": [], "pageInfo": page}}},
        },
        {
            "method": "POST",
            "path": "",
            "operation": "Viewer",
            "response": {"data": {"viewer": {"id": "user-you", "displayName": "you"}}},
        },
    ]
