"""A project's chats (core/chats.py) and their routes (web/chat_api.py)."""

from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

import pytest
import yaml
from starlette.testclient import TestClient

from agentd import decisions, git, roles
from agentd.core import chats, launcher
from agentd.models import Agent, RunStatus
from agentd.runner import system_prompt
from agentd.service import Orchestrator, OrchestratorError
from agentd.web.app import app

ORIGIN = {"origin": "http://localhost"}  # the page's own POSTs carry it (app.LocalOnly)
URL = "/api/projects/demo/chats"


@pytest.fixture
def client() -> TestClient:
    return TestClient(app, base_url="http://localhost")


@pytest.fixture(autouse=True)
def no_runners(monkeypatch: pytest.MonkeyPatch) -> None:
    """Turns are queued and never run: a test ends them itself (`finish`)."""
    monkeypatch.setattr(launcher, "launch", lambda store, run: None)
    monkeypatch.setattr("agentd.store.Store.reconcile", lambda self: None)


def post(client: TestClient, path: str = "", **body: Any) -> dict[str, Any]:
    reply = client.post(URL + path, json=body, headers=ORIGIN)
    assert reply.status_code == 200, reply.text
    return reply.json()


def refused(client: TestClient, path: str = "", **body: Any) -> str:
    reply = client.post(URL + path, json=body, headers=ORIGIN)
    assert reply.status_code == 400, reply.text
    return reply.json()["error"]


def listed(client: TestClient, query: str = "") -> list[dict[str, Any]]:
    reply = client.get(URL + query)
    assert reply.status_code == 200, reply.text
    return reply.json()["chats"]


def finish(orch: Orchestrator, status: RunStatus = RunStatus.DONE) -> None:
    for run in orch.store.active_runs():
        orch.store.finish_run(run.id, status)


def worktree(orch: Orchestrator, project: str, agent_id: str) -> None:
    """The agent's worktree as its first turn makes it, with one commit."""
    agent = orch.agent(agent_id)
    git.add_worktree(orch.project(project).path, Path(agent.cwd), agent.branch, agent.base_ref)
    (Path(agent.cwd) / "new.txt").write_text("new")
    for args in (
        ["add", "."],
        ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "new"],
    ):
        subprocess.run(["git", "-C", agent.cwd, *args], check=True)


# -- the title -------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("message", "title"),
    [
        ("Fix the login", "Fix the login"),
        ("\n\n## Fix   the login\nIt fails.", "Fix the login"),
        ("```\n- why does it fail?", "why does it fail?"),
        ("...", "New chat"),
        ("word " * 30, "word " * 11 + "word…"),
        ("x" * 80, "x" * 59 + "…"),
    ],
)
def test_the_title_comes_from_the_message(message: str, title: str) -> None:
    assert chats.title_of(message) == title
    assert len(title) <= chats.TITLE_CHARS


# -- starting --------------------------------------------------------------------------


def test_a_message_starts_a_chat_without_a_worktree(
    orch: Orchestrator, project: str, client: TestClient
) -> None:
    reply = post(client, message="How does the login work?\nBriefly.")

    chat = reply["chat"]
    lead = orch.agent(chat["id"])
    assert (lead.role, lead.workflow, lead.title) == ("lead", None, "How does the login work?")
    assert lead.cwd == orch.project(project).path and not lead.owns_worktree
    assert orch.get_run(reply["run_id"]).prompt == "How does the login work?\nBriefly."
    assert chat["title"] == "How does the login work?" and chat["state"] == "working"
    assert (chat["branch"], chat["worktree"], chat["workflow"]) == (None, None, None)
    assert chat["worktree_agent"] is None
    assert chat["lead"] == {"id": lead.id, "provider": "fake", "status": "waiting"}
    assert reply["note"] is None
    assert listed(client) == [chat]


def test_a_chat_takes_the_repos_default_workflow_or_the_given_one(
    orch: Orchestrator, project: str, client: TestClient
) -> None:
    folder = Path(orch.project(project).path) / ".agents"
    folder.mkdir()
    (folder / "config.yaml").write_text(yaml.safe_dump({"workflow": "solo"}))

    assert post(client, message="One")["chat"]["workflow"] == "solo"
    given = post(client, message="Two", workflow="budget", provider="fake", model="m-1")["chat"]
    assert given["workflow"] == "budget"
    assert orch.agent(given["id"]).model == "m-1"


def team_workflow(orch: Orchestrator, project: str, name: str, **fields: Any) -> None:
    """A workflow of the repo without steps: one lead and its team."""
    folder = Path(orch.project(project).path) / ".agents" / "workflows"
    folder.mkdir(parents=True, exist_ok=True)
    data = {"name": name, "description": "A team.", "roles": {"lead": {}}, **fields}
    (folder / f"{name}.yaml").write_text(yaml.safe_dump(data))


def test_a_trial_is_started_and_titled_as_one(
    orch: Orchestrator, project: str, client: TestClient
) -> None:
    chat = post(client, message="Fix the login\n\nThe issue's text", workflow="solo", trial=True)
    assert chat["chat"]["title"] == "Trial: Fix the login"
    assert orch.in_trial(chat["chat"]["id"])
    ordinary = post(client, message="Fix the login", workflow="solo", trial=False)["chat"]
    assert ordinary["title"] == "Fix the login" and not orch.in_trial(ordinary["id"])


def test_a_trial_needs_a_workflow_with_steps(
    orch: Orchestrator, project: str, client: TestClient
) -> None:
    team_workflow(orch, project, "one-team")
    assert "a trial names the workflow it tries" in refused(client, message="x", trial=True)
    assert "only a workflow with steps can be tried, and 'one-team' has none" in refused(
        client, message="x", workflow="one-team", trial=True
    )
    assert "'trial' is true or false" in refused(client, message="x", trial="yes")
    assert listed(client) == []


def test_a_chat_says_whether_its_workflow_plans(
    orch: Orchestrator, project: str, client: TestClient
) -> None:
    # The app shows the chat's Plan tab by it: a plan gate plans; a chat on default runs its
    # steps, whose plan is a step's; a chat on Auto has no workflow until its lead picks one.
    team_workflow(orch, project, "careful", gates={"plan": True})
    planned = post(client, message="One", workflow="careful")["chat"]
    alone = post(client, message="Two", workflow="default")["chat"]
    auto = post(client, message="Three")["chat"]

    assert (planned["plans"], alone["plans"], auto["plans"]) == (True, False, False)
    # A task's lead started with a worktree outside a chat runs default's team, which plans.
    task = orch.create_agent(project, role="lead", worktree=True)
    assert {chat["id"]: chat["plans"] for chat in listed(client)}[task.id] is True
    orch.store.delete_agent(task.id)
    assert {chat["id"]: chat["plans"] for chat in listed(client)} == {
        planned["id"]: True,
        alone["id"]: False,
        auto["id"]: False,
    }


def test_a_refused_start_leaves_no_chat(
    orch: Orchestrator, project: str, client: TestClient
) -> None:
    assert refused(client, message="  ") == "'message' is required"
    assert refused(client, message=3) == "'message' must be a text"
    assert "nope" in refused(client, message="Hi", workflow="nope")
    assert "nope" in refused(client, message="Hi", provider="nope")
    assert listed(client) == [] and orch.store.list_agents(project) == []
    unknown = client.get("/api/projects/nope/chats")
    assert unknown.status_code == 400 and "unknown project" in unknown.json()["error"]


def test_another_sites_page_reads_and_starts_nothing(project: str, client: TestClient) -> None:
    foreign = {"origin": "http://evil.example"}

    assert client.get(URL, headers=foreign).status_code == 403
    assert client.post(URL, json={"message": "Hi"}, headers=foreign).status_code == 403
    assert listed(client) == []


# -- the worktree ----------------------------------------------------------------------


@pytest.mark.usefixtures("team_chats")  # its workers start before any step
def test_a_change_gives_the_chat_the_worktree_of_its_first_worker(
    orch: Orchestrator, project: str, client: TestClient
) -> None:
    lead = post(client, message="How does it work?")["chat"]["id"]

    worker = orch.create_agent(project, parent_id=lead)
    second = orch.create_agent(project, parent_id=lead)

    [chat] = listed(client)
    assert worker.owns_worktree and second.cwd == worker.cwd
    assert (chat["branch"], chat["worktree"]) == (worker.branch, worker.cwd)
    assert chat["worktree_agent"] == worker.id
    assert chat["agents"] == 3


@pytest.mark.usefixtures("team_chats")  # its workers start before any step
def test_a_sub_leads_worktree_is_not_the_chats(
    orch: Orchestrator, project: str, client: TestClient
) -> None:
    lead = post(client, message="Two parts")["chat"]["id"]
    sub = orch.create_agent(project, parent_id=lead, role="lead", worktree=True)
    orch.create_agent(project, parent_id=sub.id, worktree=True)

    [chat] = listed(client)

    assert chat["id"] == lead and chat["branch"] is None
    worker = orch.create_agent(project, parent_id=lead)
    assert listed(client)[0]["branch"] == worker.branch


@pytest.mark.usefixtures("team_chats")  # its workers start before any step
def test_a_chat_from_another_branch_starts_its_worktrees_there(
    orch: Orchestrator, project: str, client: TestClient
) -> None:
    subprocess.run(["git", "-C", orch.project(project).path, "branch", "release"], check=True)

    lead = post(client, message="Fix the release", branch="release")["chat"]["id"]

    assert orch.agent(lead).base_ref == "release" and not orch.agent(lead).owns_worktree
    worker = orch.create_agent(project, parent_id=lead)
    sub = orch.create_agent(project, parent_id=lead, role="lead", worktree=True)
    assert worker.base_ref == sub.base_ref == "release"
    assert orch.create_agent(project, parent_id=lead, base="main").base_ref == "main"
    assert orch.create_agent(project, parent_id=sub.id, worktree=True).base_ref == "main"


def test_the_lead_is_told_which_branch_its_task_starts_from(
    orch: Orchestrator, project: str, client: TestClient
) -> None:
    subprocess.run(["git", "-C", orch.project(project).path, "branch", "release"], check=True)
    lead = orch.agent(post(client, message="Fix it", branch="release")["chat"]["id"])
    plain = orch.agent(post(client, message="Fix it")["chat"]["id"])

    def prompt(agent: Agent) -> str:
        return system_prompt(agent, orch.project(project), roles.load("lead"), bot_coauthor=False)

    assert "Your task's worktrees start from branch `release`." in prompt(lead)
    assert "worktrees start from" not in prompt(plain)


@pytest.mark.usefixtures("team_chats")  # its workers start before any step
def test_a_chat_without_a_branch_starts_from_the_projects_base(
    orch: Orchestrator, project: str, client: TestClient
) -> None:
    lead = post(client, message="Fix it", branch=" ")["chat"]["id"]

    assert orch.agent(lead).base_ref is None
    assert orch.create_agent(project, parent_id=lead).base_ref == orch.project(project).base_branch


def test_a_chat_from_a_branch_that_is_not_there_is_refused(
    orch: Orchestrator, project: str, client: TestClient
) -> None:
    assert "no branch 'gone'" in refused(client, message="Hi", branch="gone")
    assert "no branch" in refused(client, message="Hi", branch="-x")
    assert listed(client) == [] and orch.store.list_agents(project) == []


def test_a_chat_whose_workers_have_worktrees_of_their_own_names_none(
    orch: Orchestrator, project: str, client: TestClient
) -> None:
    team_workflow(orch, project, "apart", team={"worktrees": "separate"})
    lead = post(client, message="Try some ways", workflow="apart")["chat"]["id"]
    assert orch.create_agent(project, parent_id=lead).owns_worktree

    assert listed(client)[0]["worktree"] is None


# -- the listing -----------------------------------------------------------------------


@pytest.mark.usefixtures("team_chats")  # its workers start before any step
def test_the_state_of_a_chat_is_its_teams(
    orch: Orchestrator, project: str, client: TestClient
) -> None:
    lead = post(client, message="Fix it")["chat"]["id"]
    worker = orch.create_agent(project, parent_id=lead)
    finish(orch)
    assert listed(client)[0]["state"] == "in_review"

    orch.store.add_run(worker.id, "slice")
    assert listed(client)[0]["state"] == "working"

    asked = orch.request_decision(lead, "Which one?", ["a", "b"])
    assert listed(client)[0]["state"] == "waiting"  # on the owner, while the worker goes on

    decisions.withdraw(orch.store, asked.id, lead)
    finish(orch, RunStatus.FAILED)
    orch.store.add_run(lead, "again")
    finish(orch, RunStatus.FAILED)
    [chat] = listed(client)
    assert (chat["state"], chat["lead"]["status"]) == ("in_review", "failed")


@pytest.mark.usefixtures("team_chats")  # its workers start before any step
def test_a_memory_card_does_not_keep_a_chat_waiting(
    orch: Orchestrator, project: str, client: TestClient
) -> None:
    lead = post(client, message="Fix it")["chat"]["id"]
    finish(orch)
    asked = orch.request_decision(lead, "Remember this?", ["yes"])
    with orch.store.connection() as conn:
        conn.execute("UPDATE decisions SET kind = 'memory' WHERE id = ?", (asked.id,))

    assert listed(client)[0]["state"] == "in_review"


def test_the_list_has_every_task_and_not_the_projects_lead(
    orch: Orchestrator, project: str, client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    times = iter(f"2026-01-01T00:00:{second:02}+00:00" for second in range(60))
    monkeypatch.setattr("agentd.store.now", lambda: next(times))
    task = orch.create_agent(project, name="issue-7", role="lead", worktree=True)
    chat = post(client, message="Hello")["chat"]
    orch.create_agent(project, name="alone")  # no lead, no chat

    project_lead = orch.lead(project)

    assert project_lead.id not in (task.id, chat["id"])
    assert orch.lead(project).id == project_lead.id
    rows = listed(client)
    assert [row["id"] for row in rows] == [chat["id"], task.id]  # the last active first
    assert (rows[1]["title"], rows[1]["branch"]) == ("issue-7", task.branch)
    orch.send(task.id, "go on")
    assert [row["id"] for row in listed(client)] == [task.id, chat["id"]]


def test_a_task_started_without_a_name_is_titled_from_its_message(
    client: TestClient, orch: Orchestrator, project: str
) -> None:
    def started(**body: Any) -> str | None:
        body = {"project": project, "task": "# Fix the login\nIt fails.", **body}
        reply = client.post("/api/agents", json=body, headers=ORIGIN)
        assert reply.status_code == 200, reply.text
        return orch.agent(reply.json()["agent_id"]).title

    assert started(role="lead", worktree=True) == "Fix the login"
    assert listed(client)[0]["title"] == "Fix the login"
    assert started(role="lead", worktree=True, name="issue-7") is None
    assert started() is None  # a worker leads no chat


# -- renaming and archiving ------------------------------------------------------------


def test_a_chat_is_renamed(orch: Orchestrator, project: str, client: TestClient) -> None:
    chat = post(client, message="Fix it")["chat"]["id"]

    assert post(client, f"/{chat}/rename", title="  The  login ")["chat"]["title"] == "The login"

    assert listed(client)[0]["title"] == "The login"
    assert orch.view(orch.agent(chat))["title"] == "The login"
    assert "not empty" in refused(client, f"/{chat}/rename", title=" ")
    assert "at most 200" in refused(client, f"/{chat}/rename", title="x" * 201)
    lead = orch.lead(project).id
    assert "unknown chat" in refused(client, f"/{lead}/rename", title="Mine")


@pytest.mark.usefixtures("team_chats")  # its workers start before any step
def test_an_archived_chat_leaves_the_list_and_comes_back(
    orch: Orchestrator, project: str, client: TestClient
) -> None:
    chat = post(client, message="Fix it")["chat"]["id"]
    assert "queued or running" in refused(client, f"/{chat}/archive")
    finish(orch)

    assert post(client, f"/{chat}/archive") == {"archived": chat}

    assert listed(client) == []
    [archived] = listed(client, "?archived=1")
    assert archived["id"] == chat and archived["archived"] is True
    orch.send(chat, "one more thing")
    assert [row["id"] for row in listed(client)] == [chat]


@pytest.mark.usefixtures("team_chats")  # its workers start before any step
def test_archiving_asks_about_the_teams_unmerged_work_and_keeps_its_worktree(
    orch: Orchestrator, project: str, client: TestClient
) -> None:
    chat = post(client, message="Fix it")["chat"]["id"]
    worker = orch.create_agent(project, parent_id=chat)
    worktree(orch, project, worker.id)
    finish(orch)

    asked = post(client, f"/{chat}/archive")

    assert f"{worker.id} has 1 commit not merged" in asked["confirm"]
    assert len(listed(client)) == 1
    assert post(client, f"/{chat}/archive", confirm=True) == {"archived": chat}
    orch.send(chat, "go on")
    assert orch.create_agent(project, parent_id=chat).cwd == worker.cwd


@pytest.mark.usefixtures("team_chats")  # its workers start before any step
def test_a_merged_chat_is_cleaned_up_and_the_projects_lead_never(
    orch: Orchestrator, project: str, client: TestClient
) -> None:
    chat = post(client, message="Fix it")["chat"]["id"]
    worker = orch.create_agent(project, parent_id=chat)
    worktree(orch, project, worker.id)
    finish(orch)
    head = subprocess.run(
        ["git", "-C", worker.cwd, "rev-parse", "HEAD"], check=True, capture_output=True, text=True
    ).stdout.strip()

    assert orch.clean_up_task(chat, head) == {"removed": [worker.id], "archived": chat}
    with pytest.raises(OrchestratorError, match="only a task's lead"):
        orch.clean_up_task(orch.lead(project).id, head)
