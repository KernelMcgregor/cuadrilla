"""What each agent of a chat is for and what it did (core/team_view.py): its result, commits,
files, time and cost. No CLI runs: the tests write the record a turn would."""

from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from agentd import git, record
from agentd.core import folders, git_steps, launcher
from agentd.models import Agent, FileEdit, Run, RunStatus, ToolCall, Usage
from agentd.service import Orchestrator, OrchestratorError
from agentd.web.app import app

pytestmark = pytest.mark.usefixtures("team_chats")

WHO = ("-c", "user.name=t", "-c", "user.email=t@example.com")
SCHEMA = {"type": "object"}


@pytest.fixture(autouse=True)
def no_runners(monkeypatch: pytest.MonkeyPatch) -> None:
    """Turns are queued and never run: a test writes what they did."""
    monkeypatch.setattr(launcher, "launch", lambda store, run: None)
    monkeypatch.setattr("agentd.store.Store.reconcile", lambda self: None)
    for who in ("AUTHOR", "COMMITTER"):
        monkeypatch.setenv(f"GIT_{who}_NAME", "t")
        monkeypatch.setenv(f"GIT_{who}_EMAIL", "t@example.com")


@pytest.fixture
def lead(orch: Orchestrator, project: str) -> str:
    return orch.start_chat(project, "Show live odds")["chat"]["id"]


def tree(orch: Orchestrator, agent: Agent) -> Path:
    """The agent's worktree, as its first turn makes it."""
    git.add_worktree(orch.project("demo").path, Path(agent.cwd), agent.branch, agent.base_ref)
    return Path(agent.cwd)


def begin(orch: Orchestrator, agent: Agent, prompt: str = "go", **options: Any) -> Run:
    run = orch.store.add_run(agent.id, prompt, **options)
    orch.store.update_run(run.id, status=RunStatus.RUNNING, started_at="2026-01-01T10:00:00+00:00")
    return run


def end(orch: Orchestrator, run: Run, **fields: Any) -> None:
    ended = {"status": RunStatus.DONE, "ended_at": "2026-01-01T10:01:30+00:00", **fields}
    orch.store.update_run(run.id, **ended)


def commit(where: Path, name: str, *flags: str, date: str | None = None) -> tuple[str, str]:
    """A commit of the new file `name`: its id, and what git printed."""
    (where / name).parent.mkdir(parents=True, exist_ok=True)
    (where / name).write_text(name)
    subprocess.run(["git", "-C", str(where), "add", "-A"], check=True)
    dated = ["--date", date] if date else []
    command = ["git", "-C", str(where), *WHO, "commit", *flags, *dated, "-m", f"Add {name}"]
    said = subprocess.run(command, check=True, capture_output=True, text=True).stdout
    return git.git(where, "rev-parse", "HEAD"), said


def ran(orch: Orchestrator, run: Run, command: str, output: str = "", ms: int = 100) -> None:
    call = ToolCall("Bash", {"command": command}, ok=True, output=output, duration_ms=ms)
    record.tool(orch.store, run, call)


def edited(orch: Orchestrator, run: Run, path: str, added: int | None = 1, removed: int = 0):
    edit = FileEdit(path, "update", added=added, removed=removed, diff="")
    record.tool(orch.store, run, ToolCall("Edit", {"file": path}, ok=True, edits=[edit]))


def team(orch: Orchestrator, chat: str) -> dict[str, dict[str, Any]]:
    return {each["agent_id"]: each for each in orch.chat_team("demo", chat)["agents"]}


def shas(view: dict[str, Any]) -> list[str]:
    return [each["sha"] for each in view["commits"]]


# -- what it is for, and what came of it ---------------------------------------------------


def test_each_agent_says_what_it_is_for(orch: Orchestrator, project: str, lead: str) -> None:
    worker = orch.create_agent(
        project,
        parent_id=lead,
        name="Fix odds",
        purpose="Show the odds",
        owned_paths=["src/**"],
        provider="claude",
    )
    orch.store.add_run(worker.id, "Your brief")
    orch.store.add_run(worker.id, "And one more thing")

    views = orch.chat_team(project, lead)["agents"]

    assert [each["agent_id"] for each in views] == [lead, worker.id]
    assert views[0]["brief"] == "Show live odds" and views[0]["parent_id"] is None
    view = views[1]
    assert (view["name"], view["role"], view["purpose"]) == ("Fix odds", "worker", "Show the odds")
    assert (view["brief"], view["owned_paths"]) == ("Your brief", ["src/**"])
    assert (view["parent_id"], view["archived"], view["status"]) == (lead, False, "waiting")
    assert (view["result"], view["cost_usd"], view["worked_seconds"]) == (None, None, 0)
    assert view["commits"] == view["files"] == view["repos"] == []


def test_the_result_is_the_latest_answer(orch: Orchestrator, project: str, lead: str) -> None:
    worker = orch.create_agent(project, parent_id=lead)
    first = begin(orch, worker, output_schema=SCHEMA)
    end(
        orch, first, result='Done.\n```json\n{"status": "done"}\n```', structured={"status": "done"}
    )
    begin(orch, worker, "again")  # still at work: what it said before stands

    result = team(orch, lead)[worker.id]["result"]

    assert result["run_id"] == first.id and result["status"] == "done"
    assert result["answer"] == {"data": {"status": "done"}, "said": "Done."}
    assert result["error"] is None


def test_a_failed_turn_says_why(orch: Orchestrator, project: str, lead: str) -> None:
    worker = orch.create_agent(project, parent_id=lead)
    end(orch, begin(orch, worker), status=RunStatus.FAILED, error="no credit")

    result = team(orch, lead)[worker.id]["result"]

    assert (result["status"], result["error"], result["answer"]) == ("failed", "no credit", None)


def test_time_and_cost_are_all_its_turns(orch: Orchestrator, project: str, lead: str) -> None:
    worker = orch.create_agent(project, parent_id=lead)
    for cost in (0.25, 0.5):
        run = begin(orch, worker)
        orch.store.set_usage(run.id, worker.id, Usage(cost_usd=cost))
        end(orch, run)

    view = team(orch, lead)[worker.id]

    assert view["worked_seconds"] == 180 and view["cost_usd"] == pytest.approx(0.75)


# -- the files --------------------------------------------------------------------------------


def test_files_are_those_it_edited(orch: Orchestrator, project: str, lead: str) -> None:
    worker = orch.create_agent(project, parent_id=lead)
    other = orch.create_agent(project, parent_id=lead)
    run = begin(orch, worker)
    edited(orch, run, "src/a.py", 3, 1)
    edited(orch, run, "src/a.py", 2)
    edited(orch, run, "logo.png", None)
    edited(orch, begin(orch, other), "src/b.py")

    views = team(orch, lead)

    assert views[worker.id]["files"] == [
        {"path": "logo.png", "change": "update", "added": None, "removed": 0},
        {"path": "src/a.py", "change": "update", "added": 5, "removed": 1},
    ]
    assert [each["path"] for each in views[other.id]["files"]] == ["src/b.py"]


# -- the commits -------------------------------------------------------------------------------


def test_agents_that_share_a_worktree_have_their_own_commits(
    orch: Orchestrator, project: str, lead: str
) -> None:
    one = orch.create_agent(project, parent_id=lead)
    two = orch.create_agent(project, parent_id=lead)
    where = tree(orch, one)
    assert two.cwd == one.cwd
    made = {}
    for agent, name in ((one, "a.txt"), (two, "b.txt")):
        made[agent.id], said = commit(where, name)
        ran(orch, begin(orch, agent), "git add -A && git commit -m x", said)

    views = team(orch, lead)

    assert {key: shas(views[key]) for key in made} == {key: [sha] for key, sha in made.items()}
    assert views[lead]["commits"] == []
    [shown] = views[one.id]["commits"]
    assert (shown["subject"], shown["files"], shown["repo"]) == ("Add a.txt", ["a.txt"], None)
    # Written by a command, so no edit has its lines.
    assert views[one.id]["files"] == [
        {"path": "a.txt", "change": None, "added": None, "removed": None}
    ]


def test_a_quiet_commit_is_told_by_its_time(orch: Orchestrator, project: str, lead: str) -> None:
    one = orch.create_agent(project, parent_id=lead)
    two = orch.create_agent(project, parent_id=lead)
    where = tree(orch, one)
    ran(orch, begin(orch, two), "git status")
    ran(orch, begin(orch, one), "git commit -qm x", ms=5000)
    sha, _ = commit(where, "a.txt", "-q")

    views = team(orch, lead)

    assert shas(views[one.id]) == [sha] and shas(views[two.id]) == []


def test_two_quiet_commits_at_once_are_nobodys(orch: Orchestrator, project: str, lead: str) -> None:
    one = orch.create_agent(project, parent_id=lead)
    two = orch.create_agent(project, parent_id=lead)
    where = tree(orch, one)
    for agent in (one, two):
        ran(orch, begin(orch, agent), "git commit -qm x", ms=5000)
    sha, _ = commit(where, "a.txt", "-q")

    found = orch.chat_team(project, lead)

    assert [each["sha"] for each in found["other_commits"]] == [sha]
    assert all(each["commits"] == [] for each in found["agents"])


def test_the_owners_own_commit_is_nobodys(orch: Orchestrator, project: str, lead: str) -> None:
    worker = orch.create_agent(project, parent_id=lead)
    where = tree(orch, worker)
    edited(orch, begin(orch, worker), "a.txt")
    sha, _ = commit(where, "a.txt", date="2026-01-01T12:00:00+00:00")

    found = orch.chat_team(project, lead)

    assert [each["sha"] for each in found["other_commits"]] == [sha]


@pytest.mark.parametrize(
    ("command", "output"),
    [
        ("git status && npm run merge", ""),
        ("git merge-base main HEAD", ""),
        ("git log --grep commit", ""),
        ("git commit -m other", "[main 1234567] other\n"),  # it made another one
    ],
)
def test_only_a_quiet_commit_command_counts_by_its_time(
    orch: Orchestrator, project: str, lead: str, command: str, output: str
) -> None:
    worker = orch.create_agent(project, parent_id=lead)
    where = tree(orch, worker)
    ran(orch, begin(orch, worker), command, output, ms=5000)
    sha, _ = commit(where, "a.txt", "-q")

    assert [each["sha"] for each in orch.chat_team(project, lead)["other_commits"]] == [sha]


def test_an_edit_after_cuadrillas_commit_changes_nothing(
    orch: Orchestrator, project: str, lead: str
) -> None:
    one, two = (orch.create_agent(project, parent_id=lead) for _ in range(2))
    where = tree(orch, one)
    edited(orch, begin(orch, one), "a.txt")
    (where / "a.txt").write_text("a")
    git_steps._commit(orch.store, orch.agent(lead), "Show live odds")
    edited(orch, begin(orch, two), "a.txt")

    assert shas(team(orch, lead)[one.id]) == [git.git(where, "rev-parse", "HEAD")]


def test_a_worker_may_name_its_commits_in_its_answer(
    orch: Orchestrator, project: str, lead: str
) -> None:
    worker = orch.create_agent(project, parent_id=lead)
    where = tree(orch, worker)
    sha, _ = commit(where, "a.txt", date="2026-01-01T12:00:00+00:00")
    answer = {"commits": [{"hash": sha[:8], "subject": "Add a.txt"}, {"hash": None}, "x"]}
    end(orch, begin(orch, worker, output_schema=SCHEMA), result="Done.", structured=answer)

    assert shas(team(orch, lead)[worker.id]) == [sha]


@pytest.mark.parametrize("editors", [1, 2])
def test_cuadrillas_commit_is_of_the_one_who_edited_it(
    orch: Orchestrator, project: str, lead: str, editors: int
) -> None:
    team_of = [orch.create_agent(project, parent_id=lead) for _ in range(2)]
    where = tree(orch, team_of[0])
    for agent in team_of[:editors]:
        edited(orch, begin(orch, agent), "a.txt")
    (where / "a.txt").write_text("a")
    git_steps._commit(orch.store, orch.agent(lead), "Show live odds")
    sha = git.git(where, "rev-parse", "HEAD")

    found = orch.chat_team(project, lead)

    given = [each["sha"] for each in found["other_commits"]]
    views = {each["agent_id"]: each for each in found["agents"]}
    assert (shas(views[team_of[0].id]), given) == (([sha], []) if editors == 1 else ([], [sha]))


def test_a_deleted_agents_commit_still_shows(orch: Orchestrator, project: str, lead: str) -> None:
    worker, gone = (orch.create_agent(project, parent_id=lead) for _ in range(2))
    where = tree(orch, worker)
    run = begin(orch, gone)
    edited(orch, run, "a.txt")
    end(orch, run)
    (where / "a.txt").write_text("a")
    git_steps._commit(orch.store, orch.agent(lead), "Show live odds")
    orch.archive(gone.id, confirm=True)
    orch.remove(gone.id)

    found = orch.chat_team(project, lead)

    assert [each["agent_id"] for each in found["agents"]] == [lead, worker.id]
    assert [each["subject"] for each in found["other_commits"]] == ["Show live odds"]


def test_landed_commits_stay_and_replaced_ones_go(
    orch: Orchestrator, project: str, repo: Path, lead: str
) -> None:
    worker = orch.create_agent(project, parent_id=lead)
    where = tree(orch, worker)
    run = begin(orch, worker)
    old, said = commit(where, "a.txt")
    ran(orch, run, "git commit -m x", said)
    new, said = commit(where, "b.txt", "--amend")
    ran(orch, run, "git commit --amend -m x", said)
    assert old != new
    assert shas(team(orch, lead)[worker.id]) == [new]

    git.git(repo, "merge", "-q", "--ff-only", worker.branch)
    assert orch.code_commits(worker.id)["commits"] == []
    assert shas(team(orch, lead)[worker.id]) == [new]

    git.git(repo, "worktree", "remove", "--force", str(where))
    git.git(repo, "branch", "-D", worker.branch)
    [shown] = team(orch, lead)[worker.id]["commits"]
    assert (shown["sha"], shown["files"]) == (new, ["a.txt", "b.txt"])


# -- a folder of several repositories ----------------------------------------------------------


def test_a_folder_of_several_repositories_names_each(orch: Orchestrator, tmp_path: Path) -> None:
    folder = tmp_path / "my-app"
    for name in ("backend", "frontend"):
        (folder / name).mkdir(parents=True)
        git.git(folder / name, "init", "-q", "-b", "main")
        commit(folder / name, "code.txt", "-q")
    orch.add_project(str(folder), "my-app", "fake")
    lead = orch.start_chat("my-app", "Both")["chat"]["id"]
    agent = orch.agent(lead)
    folders.make_copy(orch.store, agent, orch.project("my-app"))
    worker = orch.create_agent("my-app", parent_id=lead)
    run = begin(orch, worker)
    sha, said = commit(Path(worker.cwd) / "backend", "odds.py")
    ran(orch, run, "cd backend && git commit -m x", said)
    edited(orch, run, "backend/odds.py")

    view = next(
        each for each in orch.chat_team("my-app", lead)["agents"] if each["agent_id"] == worker.id
    )

    assert view["repos"] == ["backend"]
    [shown] = view["commits"]
    assert (shown["sha"], shown["repo"], shown["files"]) == (sha, "backend", ["backend/odds.py"])
    assert [each["path"] for each in view["files"]] == ["backend/odds.py"]


# -- the route ---------------------------------------------------------------------------------


def test_the_route(orch: Orchestrator, project: str, lead: str) -> None:
    client = TestClient(app, base_url="http://localhost")
    url = f"/api/projects/{project}/chats/{lead}/team"

    reply = client.get(url)

    assert reply.status_code == 200
    assert reply.json() == orch.chat_team(project, lead)
    foreign = client.get(url, headers={"Origin": "https://example.com"})
    assert foreign.status_code == 403
    with pytest.raises(OrchestratorError, match="unknown chat"):
        orch.chat_team(project, "nobody")
