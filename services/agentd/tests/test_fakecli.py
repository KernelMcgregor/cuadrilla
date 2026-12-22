"""The fake CLI (tests/fakecli): every built-in provider has one, and Codex's provider runs
turns through the runner on it (FakeCodex), as Claude's does in test_mcp_wiring."""

from __future__ import annotations

import os
import shutil
from pathlib import Path

import fakecli
import pytest
from conftest import PROVIDER_CLIS
from fakecli import codex as codex_dialect
from fakeprovider import FakeClaude, FakeCodex, codex_runs

from agentd import config, providers
from agentd.models import RunStatus
from agentd.service import Orchestrator


def test_every_builtin_provider_has_a_fake_cli(fake_provider_clis: Path) -> None:
    for cls in providers.BUILTIN:
        assert cls.executable in PROVIDER_CLIS
        assert Path(shutil.which(cls.executable)).parent == fake_provider_clis
        assert cls.name in fakecli.DIALECTS, f"no dialect in tests/fakecli for {cls.name}"


@pytest.fixture
def codex_turns(orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch) -> str:
    """FakeCodex as `codex`, here and in runners. Returns the project."""
    monkeypatch.setenv(
        "ORCH_PROVIDERS", "fake=fakeprovider:FakeProvider,codex=fakeprovider:FakeCodex"
    )
    monkeypatch.setitem(providers.PROVIDERS, "codex", FakeCodex())
    monkeypatch.setenv("FAKE_CODEX_ENV", "ORCH_HOME")
    return project


def finished(orch: Orchestrator, agent_id: str) -> None:
    idle, _ = orch.wait([agent_id], timeout=60)
    assert idle


def test_a_codex_turn_and_its_resumed_turn_on_the_fake_cli(
    orch: Orchestrator, codex_turns: str
) -> None:
    agent, first = orch.spawn(codex_turns, "hello TOKENS 1000", provider="codex", worktree=False)
    finished(orch, agent.id)

    run = orch.store.get_run(first.id)
    assert run.status is RunStatus.DONE
    assert run.result.startswith("done: ") and run.result.endswith("hello TOKENS 1000")
    assert orch.store.get_agent(agent.id).session_id == codex_dialect.SESSION
    (seen,) = codex_runs(config.run_dir(first.id))
    assert seen["argv"][:2] == ["exec", "--json"] and seen["argv"][-1] == "-"
    assert seen["prompt"].endswith("\n\n---\n\nhello TOKENS 1000")  # the role opens it
    assert seen["env"] == {"ORCH_HOME": os.environ["ORCH_HOME"]}
    usage = orch.store.usage_of(agent.id)[first.id]
    tokens = (usage.input_tokens, usage.output_tokens, usage.cache_read_tokens)
    assert tokens == (1000, 100, 2000) and usage.cache_creation_tokens == 500
    assert run.cost_usd is None  # Codex reports no cost

    second = orch.send(agent.id, "FAIL")
    finished(orch, agent.id)

    run = orch.store.get_run(second.id)
    assert run.status is RunStatus.FAILED and "boom" in (run.error or "")
    (seen,) = codex_runs(config.run_dir(second.id))
    assert seen["argv"][:3] == ["exec", "resume", codex_dialect.SESSION]
    # A resumed thread has its role already; only the agent's identity opens the prompt.
    assert seen["prompt"].startswith("## Identity\n")
    assert seen["prompt"].endswith("\n\n---\n\nFAIL") and "## Context" not in seen["prompt"]

    third = orch.send(agent.id, "TOKENS 10")  # the fake keeps no running total of a thread
    finished(orch, agent.id)

    run = orch.store.get_run(third.id)
    assert run.status is RunStatus.FAILED and "no TOKENS on a resumed thread" in run.error


@pytest.fixture
def claude_turns(orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch) -> str:
    """FakeClaude as `claude`, here and in runners. Returns the project."""
    monkeypatch.setenv(
        "ORCH_PROVIDERS", "fake=fakeprovider:FakeProvider,claude=fakeprovider:FakeClaude"
    )
    monkeypatch.setitem(providers.PROVIDERS, "claude", FakeClaude())
    return project


def test_a_chat_started_with_another_program_runs_on_it(
    orch: Orchestrator, codex_turns: str
) -> None:
    # The project's default is `fake`; the composer's choice wins (the model picker, #366).
    reply = orch.start_chat(
        codex_turns, "hello", provider="codex", model="fake-codex-model", effort="high"
    )
    lead = orch.store.get_agent(reply["chat"]["lead"]["id"])
    assert lead.provider == "codex" and reply["chat"]["lead"]["provider"] == "codex"
    finished(orch, lead.id)

    (seen,) = codex_runs(config.run_dir(reply["run_id"]))
    assert seen["argv"][:2] == ["exec", "--json"]
    assert "-m" in seen["argv"] and "fake-codex-model" in seen["argv"]
    assert 'model_reasoning_effort="high"' in seen["argv"]
    assert orch.store.get_run(reply["run_id"]).status is RunStatus.DONE


def test_the_fake_claude_calls_tools_and_edits_through_its_hooks(
    orch: Orchestrator, claude_turns: str
) -> None:
    worker = orch.create_agent(claude_turns, provider="claude", owned_paths=["src/"])
    prompt = "\n".join(
        [
            "EDIT src/ok.py",
            "EDIT docs/no.md",
            "CALL list_team {}",
            'CALL spawn_agent {"project": "x", "prompt": "SLEEP 600"}',  # not a worker's tool
            "CALL mcp__elsewhere__tool {}",
        ]
    )
    run = orch.send(worker.id, prompt)
    finished(orch, worker.id)

    done = orch.store.get_run(run.id)
    assert done.status is RunStatus.DONE, done.error
    outcomes = done.result.splitlines()[-5:]
    assert outcomes[0] == "EDIT src/ok.py -> edited"
    assert outcomes[1].startswith("EDIT docs/no.md -> refused: Refused (file ownership)")
    assert outcomes[2].startswith("CALL list_team -> ") and '"team"' in outcomes[2]
    assert outcomes[3].startswith("CALL spawn_agent -> error: ")
    assert outcomes[4] == "CALL mcp__elsewhere__tool -> error: no MCP server elsewhere"
    root = Path(worker.cwd)
    assert (root / "src/ok.py").exists() and not (root / "docs/no.md").exists()
    assert orch.store.list_agents(claude_turns) == [orch.agent(worker.id)]  # spawned nothing


def test_a_cli_without_actions_says_so(orch: Orchestrator, codex_turns: str) -> None:
    agent, run = orch.spawn(codex_turns, "CALL list_team {}\nEDIT a.txt", provider="codex")
    finished(orch, agent.id)

    result = orch.store.get_run(run.id).result
    assert result.splitlines()[-2:] == ["CALL list_team -> no tool calls", "EDIT a.txt -> no edits"]
