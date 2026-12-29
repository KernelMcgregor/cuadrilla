"""Workers named for what they do, with a line on what each is for (agent_names.py)."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from agentd import agent_names, mcp_server
from agentd.models import Agent
from agentd.service import Orchestrator
from agentd.store import Store

PURPOSE = "Show the live odds on the home page's strip again."


@pytest.fixture
def project(orch: Orchestrator, repo: Path) -> str:
    return orch.add_project(str(repo), "demo", "fake").name


def spawn(orch: Orchestrator, project: str, **options: str) -> Agent:
    reply = mcp_server.spawn_agent("hello", project=project, worktree=True, **options)
    return orch.agent(reply["id"])


def test_the_tool_stores_the_name_and_the_purpose(orch: Orchestrator, project: str) -> None:
    agent = spawn(orch, project, name="Fix home strip odds", purpose=f"  {PURPOSE}\n")

    assert (agent.name, agent.purpose) == ("Fix home strip odds", PURPOSE)
    assert agent.id.startswith("fix-home-strip-odds-")
    assert agent.branch == f"orch/{agent.id}"
    view = orch.view(agent)
    assert (view["name"], view["purpose"]) == (agent.name, PURPOSE)


@pytest.mark.parametrize(
    "name", [None, "reviewer", "Reviewer", "curator", "worker-2", "h1-readpath"]
)
def test_a_name_that_says_nothing_is_made_from_the_role_and_the_purpose(
    orch: Orchestrator, project: str, name: str | None
) -> None:
    options = {} if name is None else {"name": name}

    agent = spawn(orch, project, role="reviewer", purpose=PURPOSE, **options)

    assert agent.name == "Reviewer: Show the live odds"
    assert agent.id.startswith("reviewer-show-the-live-odds-")


def test_without_a_purpose_the_name_stays_as_given(orch: Orchestrator, project: str) -> None:
    assert spawn(orch, project, name="h1-readpath").name == "h1-readpath"
    unnamed = spawn(orch, project)
    assert (unnamed.name, unnamed.purpose) == ("worker", None)


@pytest.mark.parametrize(
    ("name", "nothing"),
    [
        ("h1-readpath", True),
        ("h3-cards-cache", True),
        ("w2", True),
        ("s3-cleanup", True),
        ("3", True),
        ("Test runner", True),
        ("test_runner", True),
        ("knowledge-copy", False),
        ("H1 heading size", False),
        ("2fa-login", False),
        ("Review the login", False),
    ],
)
def test_what_says_nothing(name: str, nothing: bool) -> None:
    assert agent_names.says_nothing(name, {"worker", "test-runner"}) is nothing


def test_long_texts_are_cut_to_a_line() -> None:
    assert len(agent_names.purpose_line("word " * 100) or "") == agent_names.PURPOSE_CHARS
    assert len(agent_names.called("long " * 40, "worker", "x", ())) == agent_names.NAME_CHARS
    assert agent_names.purpose_line(" \n ") is None


def test_an_id_cut_between_words_has_no_double_hyphen(orch: Orchestrator, project: str) -> None:
    agent = orch.create_agent(project, name="a" * 31 + " word")

    assert agent.id.startswith("a" * 31 + "-") and "--" not in agent.id


def test_the_chats_checklists_say_role_and_purpose(orch: Orchestrator, project: str) -> None:
    lead = orch.create_agent(project, role="lead", title="Odds", workflow="default")
    orch.create_agent(project, name="Fix odds", parent_id=lead.id, purpose=PURPOSE)

    first, second = orch.chat_checklists(project, lead.id)

    assert (first["role"], first["purpose"]) == ("lead", None)
    assert (second["role"], second["purpose"]) == ("worker", PURPOSE)


def test_an_agent_of_older_code_has_no_purpose(tmp_path: Path) -> None:
    path = tmp_path / "old.db"
    Store(path)
    with sqlite3.connect(path) as conn:
        conn.execute("ALTER TABLE agents DROP COLUMN purpose")
        conn.execute(
            "INSERT INTO agents (id, project, name, role, provider, cwd, created_at)"
            " VALUES ('h1-readpath-3f2a', 'p', 'h1-readpath', 'worker', 'claude', '/w', 't')"
        )
    conn.close()

    agent = Store(path).get_agent("h1-readpath-3f2a")

    assert agent is not None and (agent.name, agent.purpose) == ("h1-readpath", None)
