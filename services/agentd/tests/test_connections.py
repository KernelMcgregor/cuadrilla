"""Connections (core/connections.py): connecting a service for a project, its status, signing in
through Claude Code, a sign-in that runs out in a turn, and that none of it is an agent's to do.
`claude` is a script on PATH that plays Claude Code 2.1.358; no browser and no network."""

from __future__ import annotations

import json
import os
import sys
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import click
import pytest
from fake_keychain import FakeKeychain
from fakeprovider import FakeClaude
from starlette.testclient import TestClient
from typer.testing import CliRunner

from agentd import (
    cli,
    connections,
    decisions,
    devserver,
    keychain,
    mcp,
    overnight,
    owner,
    providers,
)
from agentd.core import connections as operations
from agentd.core import done_means
from agentd.core import overnight as overnight_ops
from agentd.errors import NeedsClaudeCode, OrchestratorError
from agentd.models import SIGN_IN
from agentd.providers import claude_mcp
from agentd.providers.claude import Stream
from agentd.service import Orchestrator
from agentd.web.app import app

ORIGIN = {"Origin": "http://localhost"}
URL = "https://mcp.example.com/mcp"
# What a sign-in prints holds its address; nothing of it may be kept.
PRINTED = "https://login.example.com/authorize?state=printed-by-the-sign-in"

# State in $FAKE_CLAUDE_HOME: config.json (servers of the owner's configuration), signed.json
# (the sign-ins, each {name, entry}), calls.jsonl, and `login`, `status`: how those go.
FAKE = f"""#!{sys.executable}
import json, os, sys, time
from pathlib import Path
home, argv = Path(os.environ["FAKE_CLAUDE_HOME"]), sys.argv[1:]
def read(name, default):
    return json.loads((home / name).read_text()) if (home / name).exists() else default
def write(name, value):
    (home / name).write_text(json.dumps(value))
with open(home / "calls.jsonl", "a") as log:
    log.write(json.dumps({{"argv": argv, "env": sorted(os.environ), "cwd": os.getcwd()}}) + "\\n")
config, signed = read("config.json", {{}}), read("signed.json", [])
if argv[:1] == ["mcp"]:
    name = argv[-1]
    if argv[1] == "get":
        sys.exit(0 if name in config else 1)
    if argv[1] == "add-json":
        assert argv[2:4] == ["--scope", "user"] and argv[-1] == "-"
        config[argv[-2]] = json.loads(sys.stdin.read())
        write("config.json", config)
    elif argv[1] == "remove":
        if config.pop(name, None) is None:
            sys.exit(1)
        write("config.json", config)
    elif argv[1] == "logout":
        write("signed.json", [each for each in signed if each["name"] != name])
    elif argv[1] == "login":
        if not (sys.stdin.isatty() and sys.stdout.isatty()) or name not in config:
            sys.exit(1)
        print("Opening {PRINTED}" + "x" * 100_000, flush=True)
        how = read("login", "works")
        if how == "waits":
            time.sleep(600)
        if how == "fails":
            sys.exit(1)
        if how == "works":
            write("signed.json", [*signed, {{"name": name, "entry": config[name]}}])
    sys.exit(0)
path = argv[argv.index("--mcp-config") + 1]
assert "--strict-mcp-config" in argv and os.stat(path).st_mode & 0o777 == 0o600
((name, entry),) = json.loads(Path(path).read_text())["mcpServers"].items()
(home / "entry.json").write_text(json.dumps(entry))
asked = 0
for line in sys.stdin:
    request = json.loads(line)
    answer = {{"models": []}}
    if request["request"]["subtype"] == "mcp_status":
        asked += 1
        how = read("status", {{}}).get(name)
        found = how or {{"status": "connected"}}
        if not how and entry.get("type") == "http" and {{"name": name, "entry": entry}} not in signed:
            found = {{"status": "needs-auth"}}
        if asked == 1:
            found = {{"status": "pending"}}
        answer = {{"mcpServers": [{{"name": name, **found}}]}}
    response = {{"subtype": "success", "request_id": request["request_id"], "response": answer}}
    print(json.dumps({{"type": "system"}}), flush=True)
    print(json.dumps({{"type": "control_response", "response": response}}), flush=True)
"""


class Claude:
    def __init__(self, home: Path) -> None:
        self.home = home

    def read(self, name: str) -> Any:
        path = self.home / name
        return json.loads(path.read_text()) if path.exists() else None

    def set(self, name: str, value: Any) -> None:
        (self.home / name).write_text(json.dumps(value))

    @property
    def calls(self) -> list[dict]:
        path = self.home / "calls.jsonl"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def ran(self, *start: str) -> list[list[str]]:
        return [c["argv"] for c in self.calls if c["argv"][: len(start)] == list(start)]


@pytest.fixture(autouse=True)
def claude(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Claude:
    folder, home = tmp_path / "bin", tmp_path / "fake-claude"
    folder.mkdir()
    home.mkdir()
    (folder / "claude").write_text(FAKE)
    (folder / "claude").chmod(0o755)
    monkeypatch.setenv("PATH", f"{folder}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setenv("FAKE_CLAUDE_HOME", str(home))
    monkeypatch.setattr(claude_mcp, "ASK_AGAIN_SECONDS", 0.01)
    monkeypatch.delenv(devserver.TURN_ENV, raising=False)
    return Claude(home)


@pytest.fixture
def keys(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> FakeKeychain:
    (tmp_path / "keychain").mkdir()
    found = FakeKeychain(tmp_path / "keychain")
    monkeypatch.setenv(keychain.ENV, str(found.program))
    return found


def until(check: Callable[[], Any], seconds: float = 60) -> Any:
    deadline = time.monotonic() + seconds
    while not (found := check()):
        assert time.monotonic() < deadline
        time.sleep(0.05)
    return found


def one(orch: Orchestrator, project: str, name: str) -> dict[str, Any]:
    return operations.connection(orch, project, name)


def settled(orch: Orchestrator, project: str, name: str) -> dict[str, Any]:
    """The connection once its sign-in is over."""
    until(lambda: one(orch, project, name)["state"] != "signing_in")
    return one(orch, project, name)


def workos(orch: Orchestrator, project: str, environment: str = "test") -> str:
    return orch.connect(project, {"service": "workos", "environment": environment})["name"]


def signed_in(orch: Orchestrator, project: str) -> str:
    name = workos(orch, project)
    orch.sign_in(project, name, claude_code=True)
    assert settled(orch, project, name)["state"] == "connected"
    return name


# -- connecting ------------------------------------------------------------------------


def test_the_services_ready_to_pick_are_servers_that_pass_the_checks() -> None:
    found = connections.services()

    assert list(found) == ["workos", "azure", "microsoft-foundry", "vercel", "supabase", "sentry"]
    for each in found.values():
        given = {"url": each.url} if each.url else {"command": each.command, "args": each.args}
        assert mcp.server("x", **given)
        assert each.signs_in in (connections.BROWSER, connections.PROGRAM, connections.UNAVAILABLE)
        assert (each.signs_in == connections.UNAVAILABLE) == bool(each.unavailable)


def test_a_picked_service_is_on_for_the_projects_leads_only(
    orch: Orchestrator, project: str, claude: Claude
) -> None:
    found = orch.connect(project, {"service": "workos", "environment": "production"})

    assert (found["name"], found["title"], found["environment"]) == (
        "workos-production",
        "WorkOS",
        "production",
    )
    assert (found["state"], found["signs_in"]) == ("unchecked", "browser")
    assert claude.calls == []  # nothing is started or signed in yet
    lead = orch.create_agent(project, role="lead", worktree=False, provider="claude")
    worker = orch.create_agent(project, worktree=False, provider="claude")
    assert orch.agent_capabilities(lead.id)["on"] == ["mcp:workos-production"]
    assert orch.agent_capabilities(worker.id)["on"] == []


def test_it_belongs_to_its_project_unless_you_say_so(
    orch: Orchestrator, project: str, tmp_path: Path
) -> None:
    (tmp_path / "other").mkdir()
    other = orch.add_project(str(tmp_path / "other"), "other", "fake").name
    workos(orch, project)
    assert orch.project_connections(other)["connections"] == []
    # Each project may have its own account: another connection, with a sign-in of its own.
    assert workos(orch, other) == "workos-test-2"

    orch.connect(project, {"service": "vercel", "environment": "test", "every_project": True})
    assert {c["title"] for c in orch.project_connections(other)["connections"]} == {
        "WorkOS",
        "Vercel",
    }


def test_a_service_may_be_connected_for_test_and_for_production(
    orch: Orchestrator, project: str
) -> None:
    assert [workos(orch, project, where) for where in ("test", "production")] == [
        "workos-test",
        "workos-production",
    ]
    with pytest.raises(OrchestratorError, match="WorkOS \\(test\\) is connected already"):
        workos(orch, project)
    with pytest.raises(OrchestratorError, match="connected already"):  # also by its address
        orch.connect(project, {"url": "https://mcp.workos.com/mcp", "environment": "test"})
    picked = orch.project_connections(project)["services"][0]
    assert (picked["id"], picked["connected"]) == ("workos", ["production", "test"])


def test_any_other_server_by_address_or_command(orch: Orchestrator, project: str) -> None:
    remote = orch.connect(project, {"url": URL, "title": "Our docs", "environment": "test"})
    local = orch.connect(
        project, {"command": "docs-db-mcp", "args": ["--read-only"], "environment": "test"}
    )

    assert (remote["name"], remote["target"]) == ("our-docs-test", "https://mcp.example.com")
    assert (local["name"], local["title"]) == ("docs-db-mcp-test", "docs-db-mcp")


def test_one_left_by_a_removed_project_is_in_nobodys_way(
    orch: Orchestrator, project: str, tmp_path: Path
) -> None:
    (tmp_path / "other").mkdir()
    other = orch.add_project(str(tmp_path / "other"), "other", "fake").name
    workos(orch, project)
    orch.remove_project(project)
    assert orch.project_connections(other)["services"][0]["connected"] == []
    assert workos(orch, other) == "workos-test-2"


@pytest.mark.parametrize(
    ("asked", "why"),
    [
        ({"service": "workos"}, "test.*or.*production"),
        ({"service": "workos", "environment": "staging"}, "test.*or.*production"),
        ({"service": "nope", "environment": "test"}, "no service"),
        ({"service": "workos", "url": URL, "environment": "test"}, "not both"),
        ({"service": "microsoft-foundry", "environment": "test"}, "can't be connected yet"),
        ({"environment": "test"}, "either a command"),
        ({"url": "ftp://x", "environment": "test"}, "http"),
        ({"url": 5, "environment": "test"}, "must be a text"),
        ({"url": URL, "title": "a\nb", "environment": "test"}, "one line"),
        ({"url": URL, "environment": "test", "every_project": 1}, "true or false"),
        (
            {"url": URL, "headers": {"Authorization": "a-value"}, "environment": "test"},
            "stores no secret",
        ),
    ],
)
def test_what_cannot_be_connected_says_why(
    orch: Orchestrator, project: str, asked: dict, why: str
) -> None:
    with pytest.raises(OrchestratorError, match=why):
        orch.connect(project, asked)
    assert orch.mcp_list() == []


def test_one_added_on_the_command_line_counts_as_production(
    orch: Orchestrator, project: str
) -> None:
    orch.mcp_add("docs-db", command="docs-db-mcp")
    (found,) = orch.project_connections(project)["connections"]
    assert (found["environment"], found["state"]) == ("production", "off")

    orch.set_capability("mcp:docs-db", True, project)
    assert one(orch, project, "docs-db")["state"] == "unchecked"


# -- status ----------------------------------------------------------------------------


def test_a_check_reads_each_status_and_the_command_shows_the_same(
    orch: Orchestrator, project: str, claude: Claude, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DOCS_TOKEN", "the-value")
    name = workos(orch, project)
    down = {"url": URL, "headers": {"Authorization": "${DOCS_TOKEN}"}, "environment": "test"}
    orch.connect(project, {**down, "title": "Down"})
    orch.connect(project, {"command": sys.executable, "title": "Local", "environment": "test"})
    orch.connect(project, {"command": "not-there", "title": "Gone", "environment": "test"})
    unset = {**down, "headers": {"Authorization": "${NOT_SET}"}}
    orch.connect(project, {**unset, "title": "Unset"})
    claude.set("status", {"down-test": {"status": "failed", "error": "refused\nthe-value"}})

    monkeypatch.setenv(owner.ENV, "the-owners")
    found = orch.check_connections(project, proof="the-owners")["connections"]

    assert {each["name"]: (each["state"], each["why"]) for each in found} == {
        name: ("needs_sign_in", None),
        "down-test": ("failed", "refused [redacted]"),
        "local-test": ("connected", None),
        "gone-test": ("failed", "not-there is not installed"),
        "unset-test": ("failed", "NOT_SET is not set"),
    }
    assert all(each["checked_at"] for each in found)
    assert all(owner.ENV not in call["env"] for call in claude.calls)
    shown = {entry["server"]: entry["last_status"] for entry in orch.mcp_list()}
    assert shown == {
        name: "needs-auth",
        "down-test": "failed: refused [redacted]",
        "local-test": "connected",
        "gone-test": "failed: not-there is not installed",
        "unset-test": "skipped: NOT_SET is not set",
    }


def test_a_server_with_a_key_is_checked_with_it_and_has_no_sign_in(
    orch: Orchestrator, project: str, claude: Claude, keys: FakeKeychain
) -> None:
    asked = {"url": URL, "headers": {"Authorization": "${DOCS_TOKEN}"}, "environment": "test"}
    name = orch.connect(project, {**asked, "title": "Docs"})["name"]
    orch.mcp_set_key(name, "DOCS_TOKEN", "Bearer placeholder-key")
    claude.set("status", {name: {"status": "failed", "error": "refused placeholder-key"}})

    orch.check_connections(project)
    found = one(orch, project, name)
    assert (found["state"], found["why"]) == ("failed", "refused [redacted]")
    assert found["signs_in"] == "key" and found["keys"][0]["set"] is True
    # The server got the key, in the private file only.
    entry = claude.read("entry.json")
    assert entry["headers"] == {"Authorization": "Bearer placeholder-key"}
    assert all("DOCS_TOKEN" not in call["env"] for call in claude.calls)

    with pytest.raises(OrchestratorError, match=f"mcp key {name}"):
        orch.sign_in(project, name, claude_code=True)
    assert claude.read("config.json") is None  # where a key would stay in plain text

    (keys.folder / "locked").touch()
    orch.check_connections(project, now=True)
    assert "no key DOCS_TOKEN" in one(orch, project, name)["why"]
    with pytest.raises(OrchestratorError, match="keychain"):
        orch.disconnect(project, name)
    (keys.folder / "locked").unlink()
    orch.disconnect(project, name)
    assert orch.mcp_list() == []


def test_opening_the_page_reads_only_what_is_old(
    orch: Orchestrator, project: str, claude: Claude, monkeypatch: pytest.MonkeyPatch
) -> None:
    name = workos(orch, project)
    vercel = orch.connect(project, {"service": "vercel", "environment": "test"})["name"]
    orch.project_connections(project)
    assert len(claude.ran("-p")) == 0  # looking reads nothing
    orch.check_connections(project)
    orch.check_connections(project)
    assert len(claude.ran("-p")) == 2
    orch.check_connections(project, name, now=True)
    assert len(claude.ran("-p")) == 3
    orch.set_capability(f"mcp:{vercel}", False, project, "lead")
    assert orch.check_connections(project, now=True) and len(claude.ran("-p")) == 4  # not one off
    assert one(orch, project, vercel)["state"] == "off"
    with orch.store.connection() as conn:
        conn.execute("UPDATE connections SET checked_at = '2026-01-01T00:00:00+00:00'")
    orch.check_connections(project)
    assert len(claude.ran("-p")) == 5


def test_a_server_that_never_answers_has_failed(
    orch: Orchestrator, project: str, claude: Claude, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(claude_mcp, "STATUS_SECONDS", 1.0)
    name = workos(orch, project)
    claude.set("status", {name: {"status": "pending"}})
    orch.check_connections(project)
    assert one(orch, project, name)["why"] == "no answer in 1 seconds"


# -- signing in ------------------------------------------------------------------------


def test_signing_in_first_asks_for_your_claude_code_configuration(
    orch: Orchestrator, project: str, claude: Claude
) -> None:
    name = workos(orch, project)
    with pytest.raises(NeedsClaudeCode, match="your own Claude Code sessions will see it too"):
        orch.sign_in(project, name)
    assert claude.read("config.json") is None and one(orch, project, name)["state"] == "unchecked"

    claude.set("config.json", {name: {"type": "http", "url": "https://mcp.workos.com/mcp"}})
    orch.sign_in(project, name)  # the owner has it there already
    assert settled(orch, project, name)["state"] == "connected"
    assert claude.ran("mcp", "add-json") == []
    orch.disconnect(project, name)
    assert name in claude.read("config.json")  # theirs stays


def test_a_sign_in_that_works(orch: Orchestrator, project: str, claude: Claude) -> None:
    name = workos(orch, project)
    assert orch.sign_in(project, name, claude_code=True)["state"] == "signing_in"
    found = settled(orch, project, name)

    assert (found["state"], found["why"], found["in_claude_code"]) == ("connected", None, True)
    # The very definition a turn gets, so that the turn finds the sign-in.
    server = mcp.find(orch.store, name)
    assert server
    assert claude.read("config.json") == {name: providers.claude.config_entry(server.entry())}
    orch.sign_in(project, name)  # again: nothing is asked or added
    assert settled(orch, project, name)["state"] == "connected"
    assert len(claude.ran("mcp", "add-json")) == 1


def test_nothing_a_sign_in_prints_is_kept(
    orch: Orchestrator, project: str, tmp_path: Path, capfd: pytest.CaptureFixture[str]
) -> None:
    signed_in(orch, project)
    home = tmp_path / "home"
    kept = b"".join(path.read_bytes() for path in home.rglob("*") if path.is_file())
    assert b"printed-by-the-sign-in" not in kept
    assert "printed-by-the-sign-in" not in "".join(capfd.readouterr())


def test_a_sign_in_that_fails(orch: Orchestrator, project: str, claude: Claude) -> None:
    claude.set("login", "fails")
    name = workos(orch, project)
    orch.sign_in(project, name, claude_code=True)
    found = settled(orch, project, name)
    assert found["state"] == "needs_sign_in"
    assert found["why"].startswith("The sign-in didn't work.")
    assert f"`claude mcp login {name}`" in found["why"]


def test_one_that_ends_without_a_sign_in(orch: Orchestrator, project: str, claude: Claude) -> None:
    claude.set("login", "ends")
    name = workos(orch, project)
    orch.sign_in(project, name, claude_code=True)
    found = settled(orch, project, name)
    assert found["state"] == "needs_sign_in" and "asks for it again" in found["why"]


def test_a_sign_in_that_takes_too_long(
    orch: Orchestrator, project: str, claude: Claude, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(operations, "SIGN_IN_SECONDS", 1.0)
    claude.set("login", "waits")
    name = workos(orch, project)
    orch.sign_in(project, name, claude_code=True)
    found = settled(orch, project, name)
    assert found["state"] == "needs_sign_in" and "Nobody signed in" in found["why"]


def test_a_sign_in_is_cancelled_and_one_runs_at_a_time(
    orch: Orchestrator, project: str, claude: Claude
) -> None:
    claude.set("login", "waits")
    name = workos(orch, project)
    orch.sign_in(project, name, claude_code=True)
    with pytest.raises(OrchestratorError, match="under way"):
        orch.sign_in(project, name)
    found = orch.cancel_sign_in(project, name)
    assert (found["state"], found["why"]) == ("needs_sign_in", None)


def test_a_cancelled_second_sign_in_leaves_a_connection_that_works(
    orch: Orchestrator, project: str, claude: Claude
) -> None:
    name = signed_in(orch, project)
    claude.set("login", "waits")
    orch.sign_in(project, name)
    assert orch.cancel_sign_in(project, name)["state"] == "connected"


def test_a_program_with_its_own_sign_in_says_what_to_run(
    orch: Orchestrator, project: str, claude: Claude
) -> None:
    found = orch.connect(project, {"service": "azure", "environment": "production"})
    assert (found["signs_in"], found["sign_in_command"]) == ("program", "az login")
    with pytest.raises(OrchestratorError, match="run `az login` in a terminal"):
        orch.sign_in(project, found["name"], claude_code=True)
    assert claude.calls == []


# -- disconnecting ---------------------------------------------------------------------


def test_disconnecting_signs_out_and_leaves_nothing(
    orch: Orchestrator, project: str, claude: Claude
) -> None:
    name = signed_in(orch, project)
    assert orch.disconnect(project, name) == {"removed": name, "note": None}
    assert (claude.read("config.json"), claude.read("signed.json")) == ({}, [])
    assert orch.project_connections(project)["connections"] == []
    assert connections.every(orch.store) == {} and orch.mcp_list() == []
    assert orch.store.get_settings(project) == {}
    assert workos(orch, project) == name  # as if it had never been
    assert one(orch, project, name)["state"] == "unchecked"


def test_disconnecting_says_what_claude_code_kept(
    orch: Orchestrator, project: str, claude: Claude
) -> None:
    name = signed_in(orch, project)
    claude.set("config.json", {})  # `remove` fails: it isn't there
    assert f"claude mcp remove --scope user {name}" in orch.disconnect(project, name)["note"]
    assert orch.mcp_list() == []


def test_disconnecting_while_a_sign_in_starts_leaves_nothing_in_claude_code(
    orch: Orchestrator, project: str, claude: Claude, monkeypatch: pytest.MonkeyPatch
) -> None:
    name, add = workos(orch, project), claude_mcp.add

    def slow(*args: Any) -> None:
        orch.store.remove_mcp_server(name)  # as a disconnect does that didn't wait for it
        add(*args)

    monkeypatch.setattr(claude_mcp, "add", slow)
    with pytest.raises(OrchestratorError, match="was disconnected"):
        orch.sign_in(project, name, claude_code=True)
    assert claude.read("config.json") == {} and connections.every(orch.store) == {}


def test_a_server_the_owner_took_out_of_claude_code_is_asked_for_again(
    orch: Orchestrator, turns: str, claude: Claude, monkeypatch: pytest.MonkeyPatch
) -> None:
    name = signed_in(orch, turns)
    claude.set("config.json", {})
    with pytest.raises(NeedsClaudeCode):
        orch.sign_in(turns, name)
    monkeypatch.setenv("FAKE_SIGNED_OUT", name)
    lead_turn(orch, turns, f"CALL mcp__{name}__get_policy {{}}")
    (card,) = asked(orch)
    with pytest.raises(OrchestratorError, match=f"mcp login {name} --also-claude-code"):
        orch.answer_decision(card["id"], "1")
    told = orch.answer_decision(card["id"], "I did it in a terminal")
    assert "The owner says: I did it" in orch.store.get_run(told["run_id"]).prompt
    assert orch.wait([card["agent_id"]], timeout=60)[0]


def test_disconnecting_ends_a_sign_in_under_way(
    orch: Orchestrator, project: str, claude: Claude
) -> None:
    claude.set("login", "waits")
    name = workos(orch, project)
    orch.sign_in(project, name, claude_code=True)
    orch.disconnect(project, name)
    assert connections.every(orch.store) == {}
    assert operations._running == {}


def test_a_removed_project_leaves_its_connection_to_be_removed(
    orch: Orchestrator, project: str, tmp_path: Path
) -> None:
    (tmp_path / "other").mkdir()
    other = orch.add_project(str(tmp_path / "other"), "other", "fake").name
    name = workos(orch, project)
    orch.remove_project(project)
    assert one(orch, other, name)["state"] == "off"


# -- a sign-in that runs out in a turn -------------------------------------------------


@pytest.fixture
def turns(orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch) -> str:
    """The project's Claude turns run with the fake CLI of fakecli."""
    monkeypatch.setitem(providers.PROVIDERS, "claude", FakeClaude())
    monkeypatch.setenv("ORCH_PROVIDERS", "claude=fakeprovider:FakeClaude")
    return project


def lead_turn(orch: Orchestrator, project: str, prompt: str) -> tuple[str, int]:
    agent, run = orch.spawn(project, prompt, role="lead", provider="claude", worktree=False)
    assert orch.wait([agent.id], timeout=60)[0]
    return agent.id, run.id


def asked(orch: Orchestrator) -> list[dict[str, Any]]:
    return [each for each in orch.list_decisions() if each["kind"] == connections.KIND]


def test_a_sign_in_that_runs_out_asks_and_the_lead_goes_on_after_it(
    orch: Orchestrator, turns: str, claude: Claude, monkeypatch: pytest.MonkeyPatch
) -> None:
    name = signed_in(orch, turns)
    monkeypatch.setenv("FAKE_SIGNED_OUT", name)
    claude.set("signed.json", [])

    call = f"CALL mcp__{name}__get_policy {{}}"
    lead, run_id = lead_turn(orch, turns, f"{call}\n{call}")

    assert orch.store.get_run(run_id).status == "done"  # the turn itself goes on and ends well
    said = [event.text for event in orch.store.events(lead) if event.run_id == run_id]
    assert said.count("WorkOS (test) needs you to sign in again.") == 1
    (card,) = asked(orch)
    assert (card["question"], card["options"]) == (
        "WorkOS (test) needs you to sign in again.",
        ["Sign in", "Go on without it"],
    )
    assert card["candidate"] == {"server": name}
    assert "goes on with what doesn't need it" in card["without_answer"]
    assert one(orch, turns, name)["state"] == "needs_sign_in"

    monkeypatch.delenv("FAKE_SIGNED_OUT")
    assert orch.answer_decision(card["id"], "1")["run_id"] is None
    done = until(lambda: (found := decisions.get(orch.store, card["id"])).run_id and found)
    assert (done.state, done.answer) == ("answered", "Signed in")
    assert orch.wait([lead], timeout=60)[0]
    assert "The owner has signed in" in orch.store.get_run(done.run_id).prompt
    assert settled(orch, turns, name)["state"] == "connected"


def test_a_sign_in_that_does_not_work_keeps_the_item(
    orch: Orchestrator, turns: str, claude: Claude, monkeypatch: pytest.MonkeyPatch
) -> None:
    name = signed_in(orch, turns)
    monkeypatch.setenv("FAKE_SIGNED_OUT", name)
    lead_turn(orch, turns, f"CALL mcp__{name}__get_policy {{}}")
    claude.set("signed.json", [])
    claude.set("login", "fails")
    (card,) = asked(orch)
    orch.answer_decision(card["id"], "Sign in")
    settled(orch, turns, name)
    assert asked(orch) == [card]

    answered = orch.answer_decision(card["id"], "Go on without it")
    assert "do not try to reach it another way" in orch.store.get_run(answered["run_id"]).prompt
    assert asked(orch) == []


def test_a_turn_that_starts_without_its_sign_in_asks_once(
    orch: Orchestrator, turns: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    name = workos(orch, turns)
    monkeypatch.setenv("FAKE_MCP_STATUS", json.dumps({name: "needs-auth"}))
    lead_turn(orch, turns, "hello")
    assert asked(orch) == []  # never signed in: nothing ran out
    assert one(orch, turns, name)["state"] == "needs_sign_in"

    connections.note(orch.store, name, connections.CONNECTED)
    # Somebody else sees it first: the page's check, a failure on the way.
    connections.note(orch.store, name, connections.FAILED, "refused")
    orch.check_connections(turns, now=True)
    assert one(orch, turns, name)["state"] == "needs_sign_in"
    first, _ = lead_turn(orch, turns, "hello")
    second, _ = lead_turn(orch, turns, "hello")  # each agent that waits hears of the sign-in
    assert [card["agent_id"] for card in asked(orch)] == [first, second]

    orch.answer_decision(asked(orch)[0]["id"], "2")
    assert orch.wait([first], timeout=60)[0]
    orch.send(first, "hello again")
    assert orch.wait([first], timeout=60)[0]
    assert [card["agent_id"] for card in asked(orch)] == [second]


def test_a_turn_that_finds_the_service_again_lets_the_others_go_on(
    orch: Orchestrator, turns: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    name = signed_in(orch, turns)
    monkeypatch.setenv("FAKE_SIGNED_OUT", name)
    lead, run_id = lead_turn(orch, turns, f"CALL mcp__{name}__get_policy {{}}")
    monkeypatch.delenv("FAKE_SIGNED_OUT")
    agent = orch.store.get_agent(lead)
    assert agent and done_means.busy(orch.store, agent, run_id)  # its chat waits for the owner
    orch.signed_in_tick()
    (card,) = asked(orch)

    monkeypatch.setenv("FAKE_MCP_STATUS", json.dumps({name: "connected"}))
    lead_turn(orch, turns, "hello")
    orch.signed_in_tick()
    done = decisions.get(orch.store, card["id"])
    assert (done.state, done.answer) == ("answered", "Signed in") and asked(orch) == []
    assert orch.wait([lead], timeout=60)[0]


def test_what_waits_goes_with_the_connection_and_stays_overnight(
    orch: Orchestrator, turns: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    name = signed_in(orch, turns)
    monkeypatch.setenv("FAKE_SIGNED_OUT", name)
    lead_turn(orch, turns, f"CALL mcp__{name}__get_policy {{}}")
    (card,) = asked(orch)
    assert overnight_ops.answer(orch, decisions.get(orch.store, card["id"])) is False
    assert overnight.current(orch.store) is None
    orch.disconnect(turns, name)
    assert decisions.get(orch.store, card["id"]).state == decisions.WITHDRAWN


def test_only_a_servers_own_call_says_that_its_sign_in_ran_out() -> None:
    def events(called: str, text: str, failed: bool = True) -> list[str]:
        stream = Stream()
        use = {"type": "tool_use", "id": "1", "name": called, "input": {}}
        stream.on_json({"type": "assistant", "message": {"content": [use]}})
        done = {"type": "tool_result", "tool_use_id": "1", "content": text, "is_error": failed}
        found = stream.on_json({"type": "user", "message": {"content": [done]}})
        return [event.text for event in found if event.kind == SIGN_IN]

    text = 'MCP server "svc" needs you to sign in again (run /mcp to re-authenticate)'
    assert events("mcp__svc__get", text) == ["svc"]
    assert events("mcp__other__get", text) == []
    assert events("Bash", text) == []
    assert events("mcp__svc__get", text, failed=False) == []
    assert events("mcp__svc__get", f"a ticket says: {text}") == []


# -- only the owner --------------------------------------------------------------------

POSTS = ("", "/check", "/workos-test/sign-in", "/workos-test/cancel", "/workos-test/disconnect")


def test_every_endpoint_is_the_owners(
    orch: Orchestrator, project: str, claude: Claude, monkeypatch: pytest.MonkeyPatch
) -> None:
    workos(orch, project)
    path = f"/api/projects/{project}/connections"
    client = TestClient(app, base_url="http://localhost")
    monkeypatch.setattr(owner, "_taken", "placeholder")
    proven = ORIGIN | {owner.HEADER: "placeholder"}
    bodies = {"": {"service": "vercel", "environment": "test"}}

    def call(where: str, headers: dict[str, str]) -> tuple[int, str]:
        said = client.post(path + where, json=bodies.get(where, {}), headers=headers)
        return said.status_code, said.json().get("error", "")

    def refused(headers: dict[str, str]) -> None:
        got = [call(where, headers) for where in POSTS]
        read = client.get(path, headers=headers)
        got.append((read.status_code, read.json().get("error", "")))
        assert all(code == 400 and "only the owner" in error for code, error in got)

    refused(ORIGIN)
    refused(ORIGIN | {owner.HEADER: "a guess"})
    with monkeypatch.context() as turn:
        turn.setenv(devserver.TURN_ENV, "1")
        refused(proven)
    assert claude.calls == [] and [s["server"] for s in orch.mcp_list()] == ["workos-test"]
    foreign = {"Origin": "https://example.com", owner.HEADER: "placeholder"}
    assert client.post(path, json=bodies[""], headers=foreign).status_code == 403

    connected = client.post(path, json=bodies[""], headers=proven)
    assert connected.json()["name"] == "vercel-test"
    checked = client.post(f"{path}/check", json={"now": True}, headers=proven).json()
    assert {c["state"] for c in checked["connections"]} == {"needs_sign_in"}
    assert client.post(f"{path}/check", json={"now": 1}, headers=proven).status_code == 400
    started = client.post(
        f"{path}/vercel-test/sign-in", json={"claude_code": True}, headers=proven
    ).json()
    assert started["state"] == "signing_in"
    until(lambda: client.get(path, headers=proven).json()["connections"][0]["state"] == "connected")
    gone = client.post(f"{path}/vercel-test/disconnect", json={}, headers=proven)
    assert gone.json() == {"removed": "vercel-test", "note": None}


def test_the_inbox_item_is_answered_by_the_owner_only(
    orch: Orchestrator, turns: str, claude: Claude, monkeypatch: pytest.MonkeyPatch
) -> None:
    name = signed_in(orch, turns)
    monkeypatch.setenv("FAKE_SIGNED_OUT", name)
    lead_turn(orch, turns, f"CALL mcp__{name}__get_policy {{}}")
    (card,) = asked(orch)
    monkeypatch.setattr(owner, "_taken", "placeholder")
    before = len(claude.calls)
    for answer in ("1", "2", "Signed in"):
        with pytest.raises(OrchestratorError, match="only the owner"):
            orch.answer_decision(card["id"], answer)
    assert asked(orch) == [card] and len(claude.calls) == before


def run(*args: str, **env: str) -> tuple[int, str]:
    found = CliRunner().invoke(cli.app, list(args), env=env)
    return found.exit_code, " ".join(click.unstyle(found.output).split())


def test_the_commands_sign_in_and_check(orch: Orchestrator, project: str, claude: Claude) -> None:
    orch.mcp_add("remote-docs", url=URL)
    assert (
        "remote-docs http https://mcp.example.com off (default) needs-auth"
        in run("mcp", "--refresh")[1]
    )
    code, said = run("mcp", "login", "remote-docs")
    assert code == 1 and "--also-claude-code" in said
    code, said = run("mcp", "login", "remote-docs", "--also-claude-code")
    assert code == 0 and said.endswith("remote-docs: connected")
    claude.set("signed.json", [])
    claude.set("login", "fails")
    connections.note(orch.store, "remote-docs", connections.NEEDS_AUTH)
    code, said = run("mcp", "login", "remote-docs")
    assert code == 1 and "The sign-in didn't work" in said
    claude.set("config.json", {})
    assert "claude mcp logout remote-docs" in run("mcp", "remove", "remote-docs")[1]


def test_an_agents_turn_is_refused_the_commands(
    orch: Orchestrator, project: str, claude: Claude
) -> None:
    orch.mcp_add("remote-docs", url=URL)
    lead = orch.create_agent(project, role="lead", worktree=False, provider="claude")
    for args in (("mcp", "login", "remote-docs", "--also-claude-code"), ("mcp", "--refresh")):
        for env in ({"ORCH_AGENT_ID": lead.id}, {devserver.TURN_ENV: "1"}, {cli.CHAT_ENV: "1"}):
            code, said = run(*args, **env)
            assert code == 1 and "the owner's alone" in said
    assert claude.calls == []


def test_the_sign_in_is_answered_on_the_command_line_too(
    orch: Orchestrator, turns: str, claude: Claude, monkeypatch: pytest.MonkeyPatch
) -> None:
    name = signed_in(orch, turns)
    monkeypatch.setenv("FAKE_SIGNED_OUT", name)
    lead_turn(orch, turns, f"CALL mcp__{name}__get_policy {{}}")
    monkeypatch.delenv("FAKE_SIGNED_OUT")
    (card,) = asked(orch)
    code, said = run("decide", str(card["id"]), "1")
    assert code == 0 and said.endswith(f"{name}: connected")
    assert asked(orch) == []
