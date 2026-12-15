"""The `preview` capability: the desktop app's browser tools, signed for each agent's turn,
with the secret kept out of what agents run (preview.py, ADR 0005)."""

from __future__ import annotations

import dataclasses
import json
import os
from pathlib import Path

import pytest

from agentd import capabilities, mcp, preview, providers, runner
from agentd.models import Agent
from agentd.providers.base import Invocation, RunContext, Wiring, wired_servers
from agentd.store import Store

URL = "http://127.0.0.1:41234/mcp"
SECRET = "test-secret"
# The same vector is in packages/browser-tools/tests/auth.test.ts: the two signers must agree.
VECTOR = "e498945f4ab6a0648c33645fe19616b9328c65b526a3e9e70e03c4d0641820fc"


@pytest.fixture
def desktop(monkeypatch: pytest.MonkeyPatch) -> None:
    """This process was started by the desktop app."""
    monkeypatch.setenv(preview.URL_ENV, URL)
    monkeypatch.setenv(preview.SECRET_ENV, SECRET)


@pytest.fixture
def no_desktop(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(preview.URL_ENV, raising=False)
    monkeypatch.delenv(preview.SECRET_ENV, raising=False)
    monkeypatch.setattr(preview, "_taken", None)


def agent(provider: str = "claude", cwd: str = "/tmp/my-app", own: object = None) -> Agent:
    return Agent(
        id="fix-login-3f2a",
        project="my-app",
        name="fix-login",
        role="worker",
        provider=provider,
        cwd=cwd,
        capabilities=None if own is None else json.dumps(own),
    )


def item(resolution: capabilities.Resolution) -> capabilities.Item:
    return next(found for found in resolution.items if found.name == "preview")


def test_it_signs_as_the_desktop_app_checks() -> None:
    assert preview.sign(SECRET, "fix-login-3f2a", "/tmp/my-app") == VECTOR
    # The headers packages/browser-tools/src/auth.ts reads (lower case, as Node gives them).
    assert preview.AGENT_HEADER.lower() == "x-openfleet-agent"
    assert preview.WORKTREE_HEADER.lower() == "x-openfleet-worktree"


def test_a_turn_gets_the_server_signed_for_its_agent_and_worktree(
    desktop: None, store: Store
) -> None:
    resolution = capabilities.resolve(store, agent(own={"preview": True}))

    assert item(resolution).state == capabilities.ON
    assert wired_servers(resolution.wirings) == {
        "preview": {
            "type": "http",
            "url": URL,
            "headers": {
                preview.AGENT_HEADER: "fix-login-3f2a",
                preview.WORKTREE_HEADER: "%2Ftmp%2Fmy-app",
                "Authorization": f"Bearer {VECTOR}",
            },
        }
    }
    assert any(wiring.mcp_tools for wiring in resolution.wirings)


def test_the_worktree_header_is_ascii(desktop: None) -> None:
    built = preview.wiring(agent(cwd="/tmp/my app/é"))
    assert isinstance(built, Wiring)
    headers = built.mcp_servers["preview"]["headers"]
    assert headers[preview.WORKTREE_HEADER] == "%2Ftmp%2Fmy%20app%2F%C3%A9"
    assert (
        headers["Authorization"]
        == f"Bearer {preview.sign(SECRET, 'fix-login-3f2a', '/tmp/my app/é')}"
    )


def test_without_the_desktop_app_it_is_unavailable_and_skipped(
    no_desktop: None, store: Store
) -> None:
    assert capabilities.preview_check() == (capabilities.UNAVAILABLE, preview.NO_DESKTOP)
    resolution = capabilities.resolve(store, agent(own={"preview": True}))

    assert (item(resolution).state, item(resolution).note) == (
        capabilities.SKIPPED,
        preview.NO_DESKTOP,
    )
    assert wired_servers(resolution.wirings) == {}


def test_it_is_available_from_the_desktop_app(desktop: None) -> None:
    assert capabilities.preview_check()[0] == capabilities.AVAILABLE


def test_it_is_off_by_default_and_for_claude_only(desktop: None, store: Store) -> None:
    assert item(capabilities.resolve(store, agent())).state == capabilities.OFF
    assert wired_servers(capabilities.resolve(store, agent()).wirings) == {}
    codex = capabilities.resolve(store, agent(provider="codex", own={"preview": True}))
    assert item(codex).state == capabilities.SKIPPED
    assert item(codex).note == "codex does not support it"


def test_no_turn_sees_the_secret(desktop: None) -> None:
    invocation = Invocation(argv=["claude"], stdin="")
    env = runner._child_env(invocation, agent(), "turn-token")

    assert preview.SECRET_ENV not in env
    assert env[preview.URL_ENV] == URL  # harmless without the secret


def test_a_runner_keeps_the_secret_out_of_its_own_environment(
    desktop: None, monkeypatch: pytest.MonkeyPatch, store: Store
) -> None:
    """Git, a project's hooks and the CLI start from the runner's environment: the secret
    leaves it, and the runner still signs."""
    monkeypatch.setattr(preview, "_taken", None)
    preview.take_secret()

    assert preview.SECRET_ENV not in os.environ
    assert preview.configured() == (URL, SECRET)
    built = preview.wiring(agent())
    assert isinstance(built, Wiring)
    assert built.mcp_servers["preview"]["headers"]["Authorization"] == f"Bearer {VECTOR}"
    assert runner.mcp_server(agent()).env[preview.SECRET_ENV] == SECRET


def test_a_claude_leads_own_server_passes_both_on_for_its_sub_agents(desktop: None) -> None:
    env = runner.mcp_server(agent()).env
    assert (env[preview.URL_ENV], env[preview.SECRET_ENV]) == (URL, SECRET)
    # Another provider may put its MCP servers' environment where it shows: not there.
    assert preview.SECRET_ENV not in runner.mcp_server(agent(provider="codex")).env


def test_a_leads_secret_goes_in_its_private_file_never_on_the_command_line(
    desktop: None, tmp_path: Path
) -> None:
    """A lead with no other MCP server would get its own server inline in --mcp-config, where
    ps shows it: with the secret in it, the entry goes in the turn's private file."""
    lead = dataclasses.replace(agent(), role="lead")
    ctx = RunContext(
        agent=lead,
        prompt="do it",
        system_prompt="ROLE",
        scratch=tmp_path,
        lead=True,
        mcp=runner.mcp_server(lead),
        mcp_config=tmp_path / "mcp-1.json",
    )
    invocation = providers.get("claude").invocation(ctx)

    assert SECRET not in " ".join(invocation.argv)
    assert invocation.argv[invocation.argv.index("--mcp-config") + 1] == str(ctx.mcp_config)
    written = json.loads(invocation.private_files[ctx.mcp_config])
    assert written["mcpServers"]["orch"]["env"][preview.SECRET_ENV] == SECRET


def test_without_the_desktop_app_nothing_is_passed(no_desktop: None) -> None:
    server = runner.mcp_server(agent())
    assert preview.SECRET_ENV not in server.env and not server.private


def test_no_added_server_may_take_its_name() -> None:
    with pytest.raises(ValueError, match="desktop app's browser tools"):
        mcp.check_name("preview")


@pytest.fixture
def store(tmp_path: Path) -> Store:
    return Store(tmp_path / "orch.db")
