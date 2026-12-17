"""The built-in `frontier` workflow and the Fable gate (dispatch.fable_refusal): a lead on Claude
whose workflow runs a role on Fable needs the owner's consent to spend usage credits on it, and
an account that offers Fable; otherwise it falls back to `default` and its note says why."""

from __future__ import annotations

from pathlib import Path

import pytest
import yaml
from fakeprovider import FakeClaude, claude_runs
from typer.testing import CliRunner

from agentd import cli, config, providers, settings, workflows
from agentd.core import availability
from agentd.errors import OrchestratorError
from agentd.models import RunStatus
from agentd.service import Orchestrator


@pytest.fixture
def claude(orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch) -> str:
    """FakeClaude as `claude`, here and in runners, with no model list known. Returns the
    project."""
    monkeypatch.setenv(
        "ORCH_PROVIDERS", "fake=fakeprovider:FakeProvider,claude=fakeprovider:FakeClaude"
    )
    monkeypatch.setitem(providers.PROVIDERS, "claude", FakeClaude())
    offered(monkeypatch, None)
    return project


def offered(monkeypatch: pytest.MonkeyPatch, answer: bool | None) -> None:
    """What Claude's model list says about Fable: True, False or None (no list says)."""
    monkeypatch.setattr(
        availability, "offers", lambda name, family: answer if family == "fable" else None
    )


def consent(orch: Orchestrator, value: str = "on") -> None:
    orch.update_settings({**orch.settings(), settings.FABLE_CREDITS: value})


def lead(orch: Orchestrator, project: str, workflow: str = "frontier", provider: str = "claude"):
    return orch.create_agent(
        project, role="lead", provider=provider, worktree=False, workflow=workflow
    )


# -- the gate ------------------------------------------------------------------------------


def test_without_consent_frontier_falls_back_to_default_and_says_why(
    orch: Orchestrator, claude: str
) -> None:
    agent = lead(orch, claude)

    assert orch.agent(agent.id).workflow == "default"
    assert "spends usage credits" in agent.provider_note
    assert f"{config.CLI_NAME} config fable-usage-credits on" in agent.provider_note
    assert "this lead runs 'default'" in agent.provider_note


def test_with_consent_and_fable_offered_the_lead_runs_frontier(
    orch: Orchestrator, claude: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    consent(orch)
    offered(monkeypatch, True)

    agent = lead(orch, claude)

    assert orch.agent(agent.id).workflow == "frontier"
    assert not agent.provider_note


def test_with_consent_and_an_unknown_model_list_the_lead_runs_frontier(
    orch: Orchestrator, claude: str
) -> None:
    consent(orch)

    assert orch.agent(lead(orch, claude).id).workflow == "frontier"


def test_an_account_without_fable_falls_back_to_default(
    orch: Orchestrator, claude: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    consent(orch)
    offered(monkeypatch, False)

    agent = lead(orch, claude)

    assert orch.agent(agent.id).workflow == "default"
    assert "model list does not offer" in agent.provider_note


def test_the_fallback_takes_defaults_gates(orch: Orchestrator, claude: str) -> None:
    folder = Path(orch.project(claude).path) / ".agents" / "workflows"
    folder.mkdir(parents=True, exist_ok=True)
    data = {
        "name": "fast-fable",
        "description": "A Fable lead with no plan gate.",
        "roles": {"lead": {"model": "fable"}},
        "gates": {"plan": False},
    }
    (folder / "fast-fable.yaml").write_text(yaml.safe_dump(data))

    agent = lead(orch, claude, "fast-fable")

    assert orch.agent(agent.id).workflow == "default"
    assert orch.agent(agent.id).plan_state is not None  # default's plan gate


def test_a_fable_advisor_needs_the_consent_too(orch: Orchestrator, claude: str) -> None:
    folder = Path(orch.project(claude).path) / ".agents" / "workflows"
    folder.mkdir(parents=True, exist_ok=True)
    data = {
        "name": "advised",
        "description": "An Opus lead with a Fable advisor.",
        "roles": {"lead": {"model": "opus", "advisor": "claude-fable-5-1"}},
    }
    (folder / "advised.yaml").write_text(yaml.safe_dump(data))

    assert orch.agent(lead(orch, claude, "advised").id).workflow == "default"


def test_a_workflow_without_fable_needs_no_consent(orch: Orchestrator, claude: str) -> None:
    agent = lead(orch, claude, "default")

    assert orch.agent(agent.id).workflow == "default"
    assert not agent.provider_note


def test_a_lead_on_another_provider_is_not_gated(orch: Orchestrator, claude: str) -> None:
    assert orch.agent(lead(orch, claude, provider="fake").id).workflow == "frontier"


def test_a_lead_started_in_a_frontier_task_is_gated_too(
    orch: Orchestrator, claude: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    consent(orch)
    parent = lead(orch, claude)
    consent(orch, "off")

    child = orch.create_agent(
        claude, role="lead", provider="claude", parent_id=parent.id, worktree=False
    )

    assert orch.agent(parent.id).workflow == "frontier"
    assert orch.agent(child.id).workflow == "default"


def test_a_fallback_that_runs_fable_too_is_refused(orch: Orchestrator, claude: str) -> None:
    folder = Path(orch.project(claude).path) / ".agents" / "workflows"
    folder.mkdir(parents=True, exist_ok=True)
    data = {"name": "default", "description": "Fable.", "roles": {"lead": {"model": "fable"}}}
    (folder / "default.yaml").write_text(yaml.safe_dump(data))

    with pytest.raises(OrchestratorError, match="'default' runs Fable too"):
        lead(orch, claude)
    assert not orch.store.list_agents(claude)


# -- the model list ------------------------------------------------------------------------


def entry(models: list[dict], note: str | None = None) -> list[dict]:
    return [{"name": "claude", "models": models, "models_note": note}]


@pytest.mark.parametrize(
    ("listed", "expected"),
    [
        (entry([{"value": "claude-fable-5-1", "label": "Fable 5.1"}]), True),
        (entry([{"value": "default", "label": "Claude Code default (now Fable 5.1)"}]), True),
        (entry([{"value": "claude-opus-5-5", "label": "Opus 5.5"}]), False),
        (entry([{"value": "opus", "label": "opus"}], "model list may be incomplete"), None),
        (entry([], "model list loading"), None),
        ([], None),
    ],
)
def test_offers_reads_only_a_list_that_knows_the_account(
    monkeypatch: pytest.MonkeyPatch, listed: list[dict], expected: bool | None
) -> None:
    monkeypatch.setattr(availability, "checked", lambda: listed)

    assert availability.offers("claude", "fable") is expected


# -- the setting ---------------------------------------------------------------------------


def test_the_consent_is_off_until_turned_on(orch: Orchestrator) -> None:
    runner = CliRunner()
    assert not settings.fable_usage_credits(orch.store)
    assert (
        "usage credits for Fable workflows: off (default)"
        in runner.invoke(cli.app, ["config", "show"]).output
    )

    result = runner.invoke(cli.app, ["config", "fable-usage-credits", "on"])

    assert result.exit_code == 0, result.output
    assert "usage credits for Fable workflows: on" in result.output
    assert settings.fable_usage_credits(orch.store)
    runner.invoke(cli.app, ["config", "fable-usage-credits", ""])
    assert not settings.fable_usage_credits(orch.store)


def test_the_consent_is_global_only(orch: Orchestrator, project: str) -> None:
    with pytest.raises(OrchestratorError, match="only be set globally"):
        orch.update_settings({settings.FABLE_CREDITS: True}, project)


def test_an_unreadable_consent_counts_as_off(orch: Orchestrator) -> None:
    orch.store.set_settings(settings.GLOBAL, {settings.FABLE_CREDITS: "maybe"})

    assert not settings.fable_usage_credits(orch.store)


# -- the workflow --------------------------------------------------------------------------


def test_frontier_is_a_fable_lead_with_opus_workers() -> None:
    frontier = workflows.find("frontier")

    assert frontier.origin == "built-in"
    assert frontier.roles["lead"]["model"] == "fable"
    assert frontier.roles["worker"]["model"] == "opus"
    assert len(frontier.description) >= 100


def test_a_smoke_run_of_frontier(
    orch: Orchestrator, claude: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    consent(orch)
    offered(monkeypatch, True)
    frontier = workflows.find("frontier")
    agent = lead(orch, claude)

    for role in frontier.roles:
        if role != "lead":
            agent_of_role = orch.create_agent(
                claude, role=role, provider="claude", parent_id=agent.id, worktree=False
            )
            run = turn(orch, agent_of_role.id)
            assert run.status is RunStatus.DONE, (role, run.error)
            assert option(run, "--model") == frontier.roles[role]["model"], role
        else:
            run = turn(orch, agent.id)
            assert run.status is RunStatus.DONE, run.error
            assert option(run, "--model") == "fable"


def turn(orch: Orchestrator, agent_id: str):
    orch.send(agent_id, "hello")
    done, _ = orch.wait([agent_id], timeout=30)
    assert done, "agent did not finish in time"
    return orch.store.runs_of(agent_id)[-1]


def option(run, name: str) -> str | None:
    (seen,) = claude_runs(config.run_dir(run.id))
    argv = seen["argv"]
    return argv[argv.index(name) + 1] if name in argv else None
