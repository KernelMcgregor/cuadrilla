"""The demo project of the screenshot check (tests/demo, apps/desktop/shots/): it builds, and the
service reads it as the design's screens show it, without starting a single turn."""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from demo import SCENES, build, moment, repo
from starlette.testclient import TestClient

from agentd import diagrams, settings, workflows
from agentd.core import launcher
from agentd.store import Store
from agentd.web.app import app

# As the shots have it: a fixed day would pass the 14 days after which a chat in review is done.
NOW = moment()


@pytest.fixture(autouse=True)
def nothing_drawn(monkeypatch: pytest.MonkeyPatch) -> None:
    """The shots draw with the real program, which they download; here a page is only a file."""

    def draw(description: dict[str, Any], page: Path) -> None:
        page.parent.mkdir(parents=True, exist_ok=True)
        page.write_text(description["meta"]["title"])

    monkeypatch.setattr(diagrams, "draw", draw)


@pytest.fixture(autouse=True)
def nothing_starts(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """Every turn the service would start; the demo must give it none."""
    started: list[int] = []
    monkeypatch.setattr(launcher, "launch", lambda store, run: started.append(run.id))
    return started


def demo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, scene: str = "main") -> dict[str, Any]:
    made = build(tmp_path / "demo", scene, "light", NOW)
    monkeypatch.setenv("ORCH_HOME", made["home"])
    monkeypatch.setenv("ORCH_AGENTS_HOME", made["env"]["ORCH_AGENTS_HOME"])
    return made


def get(path: str) -> Any:
    reply = TestClient(app, base_url="http://localhost").get(path)
    assert reply.status_code == 200, reply.text
    return reply.json()


def chats(project: str = "OpenTicker") -> dict[str, dict[str, Any]]:
    return {chat["title"]: chat for chat in get(f"/api/projects/{project}/chats")["chats"]}


def test_the_moment_is_the_latest_monday_afternoon() -> None:
    monday = datetime(2026, 12, 21, 14, 24, tzinfo=UTC)
    assert moment(datetime(2026, 12, 24, 9, 0, tzinfo=UTC)) == monday
    assert moment(monday) == monday
    assert moment(datetime(2026, 12, 21, 14, 23, tzinfo=UTC)) == datetime(
        2026, 12, 14, 14, 24, tzinfo=UTC
    )


@pytest.mark.parametrize("scene", SCENES)
def test_every_scene_builds(tmp_path: Path, scene: str) -> None:
    made = build(tmp_path / scene, scene, "dark", NOW)
    assert Path(made["home"], "orch.db").exists()
    assert (made["folder"] is None) == (scene == "welcome")
    # No notice of its chats reaches the desktop, whatever the environment the service gets.
    assert settings.desktop_notifications(Store(Path(made["home"], "orch.db"))) is False


def test_the_chats_are_in_the_states_of_the_design(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, nothing_starts: list[int]
) -> None:
    demo(tmp_path, monkeypatch)
    listed = chats()
    states = {title: chat["state"] for title, chat in listed.items() if not title.startswith(WEEK)}
    assert states == {
        "Number roll for scores": "working",
        "Fix ESPN adapter": "working",
        "Interruption queue": "waiting",
        "Team logos in the score row": "in_review",
        "Settings: choose followed teams": "in_review",
        "Docs typo in README": "done",
        "How does the renderer pick a font?": "done",
    }
    assert listed["Number roll for scores"]["agents"] == 3
    assert listed["Fix ESPN adapter"]["workflow"] == "spec-build-approve"
    # Listing runs the service's passes (reconcile, the workflow runs' sweep, the idle rules):
    # none of them may start a turn or move a chat.
    assert chats() == listed
    assert nothing_starts == []


WEEK = ("Review PR #59", "Bump tauri", "Crypto", "Ticker stalls", "Battery")


def test_the_chats_were_last_active_when_the_list_says(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    demo(tmp_path, monkeypatch)
    minutes = {
        title: (NOW - datetime.fromisoformat(chat["last_activity"])).total_seconds() / 60
        for title, chat in chats().items()
    }
    # The list's "now", "4m", "12m", "1h", "3h", "2h" of the design.
    assert minutes["Number roll for scores"] < 1
    assert int(minutes["Fix ESPN adapter"]) == 4
    assert int(minutes["Interruption queue"]) == 12
    assert 60 <= minutes["Team logos in the score row"] < 120
    assert 180 <= minutes["Settings: choose followed teams"] < 240
    assert 120 <= minutes["Docs typo in README"] < 180


def test_the_number_roll_has_its_checklists_record_and_changes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    demo(tmp_path, monkeypatch)
    base = "/api/projects/OpenTicker/chats/number-roll"
    cards = {
        card["name"]: (card["done"], card["total"])
        for card in get(f"{base}/checklists")["checklists"]
    }
    assert cards == {"lead": (2, 5), "core": (3, 3), "renderer": (2, 5)}
    entries = get(f"{base}/record")["entries"]
    edits = [
        (edit["path"], edit["added"], edit["removed"])
        for entry in entries
        if entry["kind"] == "edit"
        for edit in entry["edits"]
    ]
    assert edits == [
        ("src-tauri/src/events.rs", 22, 3),
        ("src-tauri/src/ticker.rs", 31, 7),
        ("packages/core/src/NumberRoll.ts", 48, 6),
        ("packages/core/src/Ticker.ts", None, None),  # being written: renderer is at it
    ]
    batches = [entry for entry in entries if entry["kind"] == "commands"]
    assert [len(batch["commands"]) for batch in batches] == [3]
    team = [entry for entry in entries if entry["kind"] == "team"]
    # The lead's first went to both workers, and the renderer was briefed besides.
    assert len(team) == 7


def test_the_worktree_has_the_designs_changes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    made = demo(tmp_path, monkeypatch)
    tree = Path(made["folder"]) / ".worktrees" / "number-roll"
    counted = repo.git(tree, "diff", "--numstat", "origin/main")
    assert counted.splitlines() == [
        "48\t6\tpackages/core/src/NumberRoll.ts",
        "9\t2\tpackages/core/src/Ticker.ts",
        "22\t3\tsrc-tauri/src/events.rs",
        "31\t7\tsrc-tauri/src/ticker.rs",
    ]
    new = (tree / "packages/core/src/NumberRoll.test.ts").read_text()
    assert new.count("\n") == 31
    assert repo.git(Path(made["folder"]), "status", "--short") == ""
    assert repo.git(Path(made["folder"]), "rev-list", "--count", "origin/main..main") == "2"


def test_the_plan_waits_in_the_inbox(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    demo(tmp_path, monkeypatch)
    decisions = get("/api/state")["decisions"]
    assert [(d["kind"], d["agent_id"]) for d in decisions] == [("plan", "interrupt-queue")]


def test_the_projects_workflow_and_the_users_are_valid(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    made = demo(tmp_path, monkeypatch)
    found, problems = workflows.available(made["folder"])
    assert problems == []
    origins = {workflow.name: workflow.origin for workflow in found}
    assert origins["spec-build-approve"] == "repo"
    assert origins["loop-until-green"] == "user"


def test_the_week_has_its_spend(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    demo(tmp_path, monkeypatch)
    rows = get("/api/cost?by=model")["report"]["rows"]
    assert round(sum(row["cost_usd"] or 0 for row in rows), 2) == 18.40  # the design's Spent
    assert {row["key"] for row in rows} == {"claude-opus-5-5", "claude-sonnet-5-5", "gpt-5.2"}


def test_later_number_roll_is_in_review(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    demo(tmp_path, monkeypatch, "later")
    assert chats()["Number roll for scores"]["state"] == "in_review"


def test_the_folder_without_git_has_its_chats(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    demo(tmp_path, monkeypatch, "no-git")
    states = {title: chat["state"] for title, chat in chats("sales-forecast").items()}
    assert states == {"Retrain with December data": "working", "Clean the store CSVs": "done"}


def test_empty_openticker_has_nothing_learned_spent_or_tracked(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    made = demo(tmp_path, monkeypatch, "empty")
    assert get("/api/cost?by=model")["report"]["rows"] == []
    folder = Path(made["folder"])
    assert not (folder / ".agents" / "memory").exists()
    assert not (folder / ".knowledge").exists()
    assert not (folder / ".agents" / "issues").exists()
    assert repo.git(folder, "remote") == ""
    assert chats()["Number roll for scores"]["state"] == "working"


def test_alphalox_holds_two_repos_and_their_chats(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    made = demo(tmp_path, monkeypatch, "two-repos")
    front = Path(made["folder"]) / "frontend"
    assert repo.git(front, "status", "--short").splitlines() == [
        "M  src/api/client.ts",
        " M src/pages/Login.tsx",
        "?? src/hooks/",
    ]
    # As the design's list says: one to push, and up to date.
    behind_ahead = ("rev-list", "--left-right", "--count", "@{upstream}...HEAD")
    assert repo.git(front, *behind_ahead) == "0\t1"
    assert repo.git(front.parent / "backend", *behind_ahead) == "0\t0"
    states = {title: chat["state"] for title, chat in chats("AlphaLox").items()}
    assert states == {
        "Sign in with passkeys": "working",
        "Rate limit the login route": "working",
        "Pick a toast library": "waiting",
        "Dark mode for settings": "in_review",
        "Move to pnpm": "in_review",
        "Fix CORS on staging": "done",
        "Where is the session cookie set?": "done",
    }
    repos = {title: chat["repos"] for title, chat in chats("AlphaLox").items()}
    assert [repo["name"] for repo in repos["Move to pnpm"]] == ["backend", "frontend"]
    assert repos["Where is the session cookie set?"] == []


def test_the_passkeys_chat_works_in_both_repos(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    demo(tmp_path, monkeypatch, "two-repos")
    found = get("/api/agents/passkeys/code/changes")
    counts = [(r["name"], r["branch"], r["added"], r["removed"]) for r in found["repos"]]
    assert counts == [
        ("backend", "chat/passkeys", 120, 0),
        ("frontend", "chat/passkeys", 41, 6),
    ]
    listed = chats("AlphaLox")["Sign in with passkeys"]["repos"]
    assert [(r["name"], r["branch"], r["added"], r["removed"]) for r in listed] == counts


def test_ethera_has_the_designs_skills(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    made = demo(tmp_path, monkeypatch, "hands-on")
    monkeypatch.setenv("HOME", made["user"])
    monkeypatch.delenv("CLAUDE_CONFIG_DIR", raising=False)
    found = get("/api/inventory?project=Ethera")
    assert [row["name"] for row in found["skills"]] == [
        *("migrations", "release", "api-style", "e2e"),
        *("commit-message", "release"),
        *("docs", "pdf", "xlsx", "superpowers:brainstorming"),
    ]
    assert (len(found["instructions"]), len(found["hooks"]), len(found["mcp_servers"])) == (3, 2, 2)
    assert found["problems"] == []


def test_ethera_has_a_change_ready_to_test(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    demo(tmp_path, monkeypatch, "hands-on")
    [ready] = get("/api/state")["ready"]
    assert (ready["chat"], ready["agent"], ready["preview"]) == ("invoice-csv", "invoice-csv", True)
    assert chats("Ethera")["Invoice export to CSV"]["state"] == "waiting"


def test_the_easy_scene_says_what_happened_and_while_it_works(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, nothing_starts: list[int]
) -> None:
    """Screens 41 and 42: the outcome of the work, and the same chat before it is over."""
    demo(tmp_path / "done", monkeypatch, "easy")
    outcome = get("/api/projects/Ethera/chats/invoice-export/outcome")
    assert outcome["said"].endswith("The reviewer found no blockers.")
    changed = [(each["name"], each["added"], each["removed"]) for each in outcome["repos"]]
    assert changed == [("backend", 103, 2), ("frontend", 22, 5)]
    assert outcome["tests"] == {"command": "pytest", "ok": True}
    assert (outcome["checks"]["state"], outcome["next"]) == ("passed", "test")

    demo(tmp_path / "working", monkeypatch, "easy-working")
    assert chats("Ethera")["Invoice export to CSV"]["state"] == "working"
    # By id: another chat has an Export button too.
    agents = {each["id"]: each["status"] for each in get("/api/state")["projects"][0]["agents"]}
    assert agents["csv-export-route"] == "done" and agents["export-button"] == "running"
    assert agents["review-the-export"] == "new"
    assert nothing_starts == []


def test_the_easy_scene_has_what_each_agent_did(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, nothing_starts: list[int]
) -> None:
    """Screens 41 to 47: four agents, the commits each made in its repo, their time and cost."""
    demo(tmp_path, monkeypatch, "easy")
    states = {title: chat["state"] for title, chat in chats("Ethera").items()}
    assert states == {
        "Invoice export to CSV": "in_review",
        "Team seats on the billing page": "working",
        "Fix the trial banner on mobile": "waiting",
        "Stripe webhook retries": "in_review",
        "Audit log for admins": "in_review",
        "Rename workspace to team": "done",
        "Why is signup slow?": "done",
    }
    team = get("/api/projects/Ethera/chats/invoice-export/team")
    assert team["other_commits"] == [] and team["unreadable"] == []
    did = {
        each["name"]: (
            each["repos"],
            [commit["subject"] for commit in each["commits"]],
            [(file["path"], file["added"], file["removed"]) for file in each["files"]],
            each["worked_seconds"] // 60,
            round(each["cost_usd"], 2),
        )
        for each in team["agents"]
    }
    assert did == {
        "lead": ([], [], [], 9, 0.41),
        "CSV export route": (
            ["backend"],
            ["Test the export route", "Add GET /invoices/export.csv with the list's filters"],
            [
                ("backend/app/csv.py", 41, 0),
                ("backend/app/routers/invoices.py", 34, 2),
                ("backend/tests/test_export.py", 28, 0),
            ],
            14,
            0.62,
        ),
        "Export button": (
            ["frontend"],
            ["Pass the list filters to the export", "Add the Export CSV button"],
            [("frontend/src/InvoiceList.tsx", 22, 5)],
            11,
            0.38,
        ),
        "Review the export": ([], [], [], 5, 0.12),
    }
    seats = get("/api/projects/Ethera/chats/billing-seats/team")
    [worker] = [each for each in seats["agents"] if each["commits"]]
    assert worker["name"] == "Export button"
    [commit] = worker["commits"]
    assert (commit["subject"], commit["repo"]) == ("Seat count on the billing page", "backend")
    assert nothing_starts == []


def test_the_commit_to_scene_has_a_commit_to_push_in_each_repository(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, nothing_starts: list[int]
) -> None:
    """Screen 52: staged on frontend's release/2.5, and two commits of backend's develop to push."""
    made = demo(tmp_path, monkeypatch, "commit-to")
    front, back = (Path(made["user"]) / "src" / "Ethera" / name for name in ("frontend", "backend"))
    assert repo.git(front, "branch", "--show-current") == "release/2.5"
    staged = repo.git(front, "diff", "--cached", "--name-only").splitlines()
    assert staged == ["src/TrialBanner.test.tsx", "src/TrialBanner.tsx"]
    assert repo.git(back, "status", "--porcelain").strip() == "M app/settings.py"
    assert repo.git(back, "rev-list", "--count", "origin/develop..develop") == "2"
    assert nothing_starts == []


def test_the_move_scene_has_branches_to_move_work_between(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, nothing_starts: list[int]
) -> None:
    """Screen 54: develop, release/2.5, main and the chats' branches; the export goes into develop."""
    demo(tmp_path, monkeypatch, "move")
    rows = get("/api/projects/Ethera/branches")["repos"]
    [back] = [each["branches"] for each in rows if each["name"] == "backend"]
    assert [(each["name"], each["is"]) for each in back] == [
        ("develop", "work"),
        ("release/2.5", None),
        ("main", "release"),
        ("orch/billing-seats", "chat"),
        ("orch/invoice-export", "chat"),
    ]
    asked = {"action": "merge", "source": "orch/invoice-export", "target": "develop"}
    plan = TestClient(app, base_url="http://localhost").post(
        "/api/projects/Ethera/move/plan", json=asked, headers={"Origin": "http://localhost"}
    )
    found = {each["name"]: (each["count"], each["blocked"]) for each in plan.json()["repos"]}
    assert found == {"backend": (2, None), "frontend": (2, None)}
    assert nothing_starts == []


def test_the_by_task_scene_has_work_in_every_place(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, nothing_starts: list[int]
) -> None:
    """Screen 44: your checkout's files, one from a chat, and three chats' worktrees."""
    made = demo(tmp_path, monkeypatch, "by-task")
    [file] = get("/api/projects/Ethera/applied")["files"]
    assert file == {"path": "backend/.knowledge/invoices.md", "chat_id": "invoice-export"}
    places = Path(made["home"]) / "worktrees" / "Ethera"

    def has(tree: Path) -> tuple[int, int]:
        """The files not committed, and the commits that main doesn't have."""
        changes = repo.git(tree, "status", "--porcelain", "--untracked-files=all")
        return len(changes.splitlines()), int(repo.git(tree, "rev-list", "--count", "main..HEAD"))

    assert has(Path(made["user"]) / "src" / "Ethera" / "backend") == (2, 0)
    assert has(places / "invoice-export" / "backend") == (2, 2)
    assert has(places / "billing-seats" / "backend") == (3, 1)
    assert has(places / "audit-log" / "backend") == (0, 5)
    assert chats("Ethera")["Team seats on the billing page"]["state"] == "working"
    assert nothing_starts == []


@pytest.mark.parametrize(
    ("scene", "state", "drawn"),
    [("diagram-plan", "waiting", ["plan"]), ("diagram-changed", "in_review", ["delta", "plan"])],
)
def test_the_diagram_scenes_have_them_drawn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, scene: str, state: str, drawn: list[str]
) -> None:
    monkeypatch.setenv("ORCH_HOME", str(tmp_path / "demo" / "home"))
    demo(tmp_path, monkeypatch, scene)
    chat = chats("Ethera")["Invoice export to CSV"]
    listed = get(f"/api/agents/{chat['id']}/diagrams")["diagrams"]
    assert chat["state"] == state and chat["diagrams"] is not None
    assert [each["name"] for each in listed] == drawn
    assert len(listed[0]["parts"]) == 9


def test_the_map_scene_has_a_map_two_commits_old(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ORCH_HOME", str(tmp_path / "demo" / "home"))
    demo(tmp_path, monkeypatch, "diagram-map")
    shown = get("/api/projects/Ethera/map")
    assert {each["name"]: each["behind"] for each in shown["repos"]} == {
        "backend": 2,
        "frontend": 0,
    }
    assert shown["stale"] and shown["problem"] is None and not shown["drawing"]
    parts = {part["id"]: part for each in shown["diagrams"][:1] for part in each["parts"]}
    assert [(each["title"], each["merged"]) for each in parts["invoices"]["chats"]] == [
        ("Invoice export to CSV", True)
    ]
