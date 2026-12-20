"""Which memory entries each agent was given (issue #129): the runner records the entries a
turn's Memory section lists (runner.memory_section, memories.record_received), and the owner
sees the latest record through the facade (memory_received), in the agent view and with
`memory --agent`."""

from __future__ import annotations

import dataclasses
import json
from pathlib import Path

import pytest
from typer.testing import CliRunner, Result

from agentd import cli, memory, memory_prompt, runner
from agentd.memory import Scope
from agentd.service import Orchestrator, OrchestratorError


def write(scope: Scope, repo: Path | None, **fields: object) -> memory.Entry:
    values: dict[str, object] = {
        "topic": "typography",
        "title": "Fonts are Inter",
        "body": "Use Inter for every font.",
        "type": "preference",
        "source": "all fonts should be like this",
        "origin": "owner",
    }
    values.update(fields)
    return memory.write(scope, repo if scope is not Scope.USER else None, **values)  # type: ignore[arg-type]


def section_for(
    orch: Orchestrator, project: str, agent_id: str, owned: list[str] | None = None
) -> tuple[int, str]:
    """Builds the agent's Memory section for a new run, as its runner does (`owned`: as if
    the agent owned these paths)."""
    agent = orch.agent(agent_id)
    if owned is not None:
        agent = dataclasses.replace(agent, owned_paths=json.dumps(owned))
    run = orch.store.add_run(agent.id, "go")
    return run.id, runner.memory_section(orch.store, run.id, agent, orch.project(project))


def run_cli(*args: str) -> Result:
    return CliRunner().invoke(cli.app, ["memory", *args])


def test_a_turn_records_the_entries_its_section_lists(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    write(Scope.USER, None, title="Short answers", body="Keep answers short.")
    write(Scope.PRIVATE, repo, topic="tone", title="Plain words", body="Say it plainly.")
    agent = orch.create_agent(project, name="api")

    run_id, section = section_for(orch, project, agent.id)

    assert "Plain words" in section
    assert orch.memory_received(agent.id) == {
        "run": run_id,
        "entries": [
            {"scope": "private", "id": "plain-words", "file": "tone.md", "title": "Plain words"},
            {
                "scope": "user",
                "id": "short-answers",
                "file": "typography.md",
                "title": "Short answers",
            },
        ],
    }


def test_entries_routed_away_or_left_out_by_the_cap_are_not_recorded(
    orch: Orchestrator, project: str, repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(memory_prompt, "MAX_LINES", 2)
    write(Scope.PROJECT, repo, title="Web uses Inter", body="Inter.", paths="apps/web/**")
    for n in range(3):
        write(Scope.USER, None, title=f"User {n}", body=f"User rule {n}.")
    agent = orch.create_agent(project, name="api")

    _, section = section_for(orch, project, agent.id, owned=["apps/api/"])

    ids = [entry["id"] for entry in orch.memory_received(agent.id)["entries"]]
    assert ids == ["user-0", "user-1"]
    assert "1 more entry left out" in section


def test_the_latest_turn_counts_and_a_turn_given_none_records_none(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    entry = write(Scope.PROJECT, repo)
    agent = orch.create_agent(project, name="api")
    section_for(orch, project, agent.id)
    memory.remove(Scope.PROJECT, str(repo), entry.id)

    run_id, section = section_for(orch, project, agent.id)

    assert section == ""
    assert orch.memory_received(agent.id) == {"run": run_id, "entries": []}


def test_memory_that_cannot_be_read_records_that_the_turn_got_none(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    def fail(*args: object) -> None:
        raise OSError("denied")

    monkeypatch.setattr(memory_prompt, "visible", fail)
    agent = orch.create_agent(project, name="api")

    run_id, _ = section_for(orch, project, agent.id)

    assert orch.memory_received(agent.id) == {"run": run_id, "entries": []}


def test_an_agent_without_a_record_and_an_unknown_agent(orch: Orchestrator, project: str) -> None:
    agent = orch.create_agent(project, name="api")
    orch.store.add_run(agent.id, "go")  # queued by code that records nothing yet

    assert orch.memory_received(agent.id) == {"run": None, "entries": []}
    with pytest.raises(OrchestratorError, match="unknown agent"):
        orch.memory_received("nobody-0000")


def test_the_agent_view_carries_the_latest_record(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    write(Scope.PROJECT, repo)
    agent = orch.create_agent(project, name="api")
    run_id, _ = section_for(orch, project, agent.id)

    detail = orch.view(orch.agent(agent.id), detail=True)

    assert detail["memory"]["run"] == run_id
    assert [entry["id"] for entry in detail["memory"]["entries"]] == ["fonts-are-inter"]
    assert "memory" not in orch.view(orch.agent(agent.id))


def test_cli_lists_what_an_agent_was_given(orch: Orchestrator, project: str, repo: Path) -> None:
    write(Scope.PROJECT, repo)
    agent = orch.create_agent(project, name="api")
    other = orch.create_agent(project, name="web")
    run_id, _ = section_for(orch, project, agent.id)

    shown = run_cli("--agent", agent.id)

    assert shown.exit_code == 0, shown.output
    assert shown.output.splitlines() == [
        f"run {run_id} of {agent.id} was given 1 memory entry",
        "  project  typography.md#fonts-are-inter: Fonts are Inter",
    ]
    assert "no turn of" in run_cli("--agent", other.id).output
    unknown = run_cli("--agent", "nobody-0000")
    assert unknown.exit_code != 0 and "unknown agent" in unknown.output
    mixed = run_cli("--agent", agent.id, "-p", project)
    assert mixed.exit_code != 0 and "cannot be combined" in mixed.output
