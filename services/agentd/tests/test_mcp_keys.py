"""The keys of MCP servers added in cuadrilla: kept in the system's keychain (keychain.py, with a
fake one: fake_keychain.py), named in the database (mcp_keys.py), given to a turn in its private
file only (runner.py), and hidden from what is kept of the turn (redact.py)."""

from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import sys
from pathlib import Path

import click
import pytest
from fake_keychain import FakeKeychain
from fakeprovider import FakeClaude, claude_runs
from starlette.testclient import TestClient
from typer.testing import CliRunner

from agentd import cli, config, keychain, mcp_keys, owner, providers, redact, runner
from agentd.models import RunStatus
from agentd.service import Orchestrator, OrchestratorError
from agentd.web.app import app

KEY = 'Bearer placeholder "key" \\ $HOME 0123'
OTHER = "another-placeholder-key"
ORIGIN = {"Origin": "http://localhost"}
URL = "https://mcp.example.com/mcp"

# A server with one tool, which answers with the key it was started with and whether it is KEY.
SERVER = f"""
import hashlib, json, os, sys
for line in sys.stdin:
    asked = json.loads(line)
    if "id" not in asked:
        continue
    key = os.environ.get("DOCS_KEY", "no key")
    opened = hashlib.sha256(key.encode()).hexdigest() == {hashlib.sha256(KEY.encode()).hexdigest()!r}
    content = [{{"type": "text", "text": json.dumps({{"key": key, "opened": opened}})}}]
    listed = asked["method"] == "tools/list"
    result = {{"tools": [{{"name": "open"}}]}} if listed else {{"content": content}}
    answer = {{"jsonrpc": "2.0", "id": asked["id"], "result": result}}
    print(json.dumps(answer), flush=True)
"""


@pytest.fixture
def keys(tmp_path_factory: pytest.TempPathFactory, monkeypatch: pytest.MonkeyPatch) -> FakeKeychain:
    """Outside tmp_path, which the tests search for a key."""
    fake = FakeKeychain(tmp_path_factory.mktemp("keychain"))
    monkeypatch.setenv(keychain.ENV, str(fake.program))
    return fake


@pytest.fixture(autouse=True)
def nothing_hidden():
    yield
    redact.hide([])


@pytest.fixture
def docs(orch: Orchestrator) -> dict:
    return orch.mcp_add("docs", url=URL, headers={"Authorization": "${DOCS_TOKEN}"})


# -- the keychain --------------------------------------------------------------------------


@pytest.mark.parametrize("value", [KEY, OTHER, "'quoted' `x`", "x" * 3000])
def test_a_key_is_kept_replaced_and_removed(keys: FakeKeychain, value: str) -> None:
    assert keychain.read("docs", "DOCS_TOKEN") is None
    keychain.save("docs", "DOCS_TOKEN", "the one before")
    keychain.save("docs", "DOCS_TOKEN", f" {value}\n")

    assert keychain.read("docs", "DOCS_TOKEN") == value
    assert list(keys.items.values()) == [value]
    assert value not in keys.calls  # on no command line
    assert keychain.read("docs-2", "DOCS_TOKEN") is None
    keychain.remove("docs", "DOCS_TOKEN")
    keychain.remove("docs", "DOCS_TOKEN")  # none there is fine
    assert keychain.read("docs", "DOCS_TOKEN") is None and keys.items == {}


@pytest.mark.parametrize(
    ("value", "why"),
    [
        (None, "empty"), ("  ", "empty"), ("short", "at least 8"), ("two\nlines-of-it", "one line"),
        ("clé-0123456", "plain letters"), ("a-${HOME}-key", "cannot hold"), ("x" * 4000, "too long"),
    ],
)  # fmt: skip
def test_a_value_that_cannot_be_kept_is_refused(
    keys: FakeKeychain, value: object, why: str
) -> None:
    with pytest.raises(keychain.KeychainError, match=why) as refused:
        keychain.save("docs", "DOCS_TOKEN", value)
    assert keys.items == {}
    assert not value or not str(value).strip() or str(value) not in str(refused.value)


def test_a_locked_keychain_is_told_from_a_missing_key_and_never_quoted(keys: FakeKeychain) -> None:
    keychain.save("docs", "DOCS_TOKEN", OTHER)
    keys.lock()
    for act in (
        lambda: keychain.save("docs", "DOCS_TOKEN", OTHER),
        lambda: keychain.read("docs", "DOCS_TOKEN"),
        lambda: keychain.remove("docs", "DOCS_TOKEN"),
    ):
        with pytest.raises(keychain.KeychainError, match="locked") as refused:
            act()
        assert OTHER not in str(refused.value)


def test_another_home_has_keys_of_its_own(
    keys: FakeKeychain, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    keychain.save("docs", "DOCS_TOKEN", OTHER)
    monkeypatch.setenv("ORCH_HOME", str(tmp_path / "other"))
    assert keychain.read("docs", "DOCS_TOKEN") is None


SECRET_TOOL = r"""#!/bin/sh
here=$(dirname "$0")
word=$1; shift
case "$1" in --label=*) shift;; esac
echo "$word $*" >> "$here/calls"
[ -e "$here/locked" ] && { echo "secret-tool: Cannot create an item in a locked collection" >&2; exit 1; }
item="$here/$(echo "$*" | tr ' /' '__')"
case $word in
store) cat > "$item";;
lookup) [ -e "$item" ] || exit 1; cat "$item";;
clear) rm -f "$item";;
esac
"""


def test_linux_keeps_them_in_the_secret_service(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv(keychain.ENV)
    monkeypatch.setattr(keychain.sys, "platform", "linux")
    folder = tmp_path / "bin"
    folder.mkdir()
    monkeypatch.setattr(keychain.shutil, "which", lambda name: None)
    with pytest.raises(keychain.NoKeychain, match="secret-tool"):
        keychain.save("docs", "DOCS_TOKEN", KEY)
    tool = folder / "secret-tool"
    tool.write_text(SECRET_TOOL)
    tool.chmod(0o755)
    monkeypatch.setattr(keychain.shutil, "which", lambda name: str(tool))

    assert keychain.read("docs", "DOCS_TOKEN") is None
    keychain.save("docs", "DOCS_TOKEN", KEY)
    assert keychain.read("docs", "DOCS_TOKEN") == KEY
    assert "placeholder" not in (folder / "calls").read_text()
    (folder / "locked").touch()
    with pytest.raises(keychain.KeychainError, match="locked"):
        keychain.read("docs", "DOCS_TOKEN")
    (folder / "locked").unlink()
    keychain.remove("docs", "DOCS_TOKEN")
    assert keychain.read("docs", "DOCS_TOKEN") is None


# -- the owner's operations -----------------------------------------------------------------


def test_the_owner_sets_replaces_and_removes_a_key(
    orch: Orchestrator, keys: FakeKeychain, docs: dict
) -> None:
    assert docs["keys"] == [{"variable": "DOCS_TOKEN", "set": False, "set_at": None}]
    orch.mcp_set_key("docs", "DOCS_TOKEN", KEY)
    shown = orch.mcp_set_key("docs", "DOCS_TOKEN", OTHER)

    assert shown["keys"][0]["set"] is True and shown["keys"][0]["set_at"]
    assert OTHER not in json.dumps(shown) and list(keys.items.values()) == [OTHER]
    assert orch.mcp_remove_key("docs", "DOCS_TOKEN")["keys"] == docs["keys"]
    assert keys.items == {}
    with pytest.raises(OrchestratorError, match="docs has no key for DOCS_TOKEN"):
        orch.mcp_remove_key("docs", "DOCS_TOKEN")


def test_a_key_needs_a_server_that_names_its_variable(
    orch: Orchestrator, keys: FakeKeychain, docs: dict
) -> None:
    with pytest.raises(OrchestratorError, match=r"unknown MCP server 'nope' \(added: docs\)"):
        orch.mcp_set_key("nope", "DOCS_TOKEN", KEY)
    for variable in ("PATH", None, ["DOCS_TOKEN"]):
        with pytest.raises(OrchestratorError, match=r"it names: DOCS_TOKEN"):
            orch.mcp_set_key("docs", variable, KEY)
    assert keys.items == {}


def test_no_agent_sets_or_removes_a_key(
    orch: Orchestrator, project: str, keys: FakeKeychain, docs: dict
) -> None:
    agent = orch.create_agent(project, worktree=False)
    orch.mcp_set_key("docs", "DOCS_TOKEN", KEY)
    with pytest.raises(OrchestratorError, match="the owner's alone"):
        orch.mcp_set_key("docs", "DOCS_TOKEN", OTHER, agent)
    with pytest.raises(OrchestratorError, match="the owner's alone"):
        orch.mcp_remove_key("docs", "DOCS_TOKEN", agent)
    assert list(keys.items.values()) == [KEY]


def test_removing_the_server_removes_its_keys(
    orch: Orchestrator, keys: FakeKeychain, docs: dict
) -> None:
    orch.mcp_set_key("docs", "DOCS_TOKEN", KEY)
    keys.lock()
    with pytest.raises(OrchestratorError, match="the key DOCS_TOKEN of docs: .*locked"):
        orch.mcp_remove("docs")
    assert orch.mcp_show("docs")["keys"][0]["set"] is True  # nothing was removed
    keys.lock(False)
    orch.mcp_remove("docs")
    assert keys.items == {} and mcp_keys.stored(orch.store) == {}


def test_a_new_server_never_gets_the_keys_of_an_old_one(
    orch: Orchestrator, keys: FakeKeychain, docs: dict
) -> None:
    orch.mcp_set_key("docs", "DOCS_TOKEN", KEY)
    orch.store.remove_mcp_server("docs")  # as older code does, which knows no keys

    elsewhere = "https://other.example.com/mcp"
    added = orch.mcp_add("docs", url=elsewhere, headers={"Authorization": "${DOCS_TOKEN}"})
    assert added["keys"][0]["set"] is False
    entry = {"headers": {"Authorization": "${DOCS_TOKEN}"}}
    assert mcp_keys.take(orch.store, {"docs": entry}) == mcp_keys.NONE
    assert keys.items == {}


def test_nor_when_older_code_added_the_new_one(
    orch: Orchestrator, keys: FakeKeychain, docs: dict
) -> None:
    orch.mcp_set_key("docs", "DOCS_TOKEN", KEY)
    with orch.store.transaction() as conn:
        conn.execute("UPDATE mcp_keys SET set_at = '2020-01-01T00:00:00+00:00'")
    entry = {"headers": {"Authorization": "${DOCS_TOKEN}"}}
    assert mcp_keys.take(orch.store, {"docs": entry}) == mcp_keys.NONE
    assert orch.mcp_show("docs")["keys"][0]["set"] is False
    orch.mcp_set_key("docs", "DOCS_TOKEN", OTHER)
    assert mcp_keys.take(orch.store, {"docs": entry}).secrets() == [OTHER]


def test_a_machine_without_a_keychain_still_removes_the_server(
    orch: Orchestrator, keys: FakeKeychain, docs: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    orch.mcp_set_key("docs", "DOCS_TOKEN", KEY)
    monkeypatch.setenv(keychain.ENV, "off")
    with pytest.raises(OrchestratorError, match="turned off"):
        orch.mcp_set_key("docs", "DOCS_TOKEN", KEY)
    orch.mcp_remove("docs")
    assert orch.mcp_list() == []


# -- the API and the command ----------------------------------------------------------------


def test_the_api_takes_a_key_from_the_app_only_and_gives_none_back(
    orch: Orchestrator, keys: FakeKeychain, docs: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(owner.ENV, "the-apps-secret")
    at, given = "/api/mcp/servers/docs/keys", {"variable": "DOCS_TOKEN", "value": KEY}
    by_app = {**ORIGIN, owner.HEADER: "the-apps-secret"}
    with TestClient(app, base_url="http://localhost") as client:
        for path in (at, f"{at}/remove"):
            refused = client.post(path, json=given, headers=ORIGIN)
            assert refused.status_code == 400 and "only the owner" in refused.json()["error"]
        assert keys.items == {}
        saved = client.post(at, json=given, headers=by_app)
        assert saved.status_code == 200 and saved.json()["keys"][0]["set"] is True
        bad = client.post(at, json={**given, "value": {"is": OTHER}}, headers=by_app)
        listed = client.get("/api/capabilities")
        for answer in (saved, bad, listed):
            assert "placeholder" not in answer.text
        assert bad.status_code == 400
        assert client.post(at, json={"variable": "X"}, headers=by_app).status_code == 400
        gone = client.post(f"{at}/remove", json={"variable": "DOCS_TOKEN"}, headers=by_app)
        assert gone.json()["keys"][0]["set"] is False and keys.items == {}


def run(*args: str, given: str | None = None, env: dict | None = None) -> tuple[int, str]:
    result = CliRunner().invoke(cli.app, ["mcp", *args], input=given, env=env)
    return result.exit_code, " ".join(click.unstyle(result.output).split())


def test_the_command_keeps_and_removes_a_key(
    orch: Orchestrator, project: str, keys: FakeKeychain, docs: dict
) -> None:
    assert "keys DOCS_TOKEN none" in run("show", "docs")[1]
    kept = (0, "kept the key DOCS_TOKEN of docs in the keychain")
    assert run("key", "docs", given=f"{KEY}\n") == kept
    assert list(keys.items.values()) == [KEY]
    assert run("key", "mcp:docs", "DOCS_TOKEN", given=OTHER) == kept
    assert "keys DOCS_TOKEN set" in run("show", "docs")[1]

    agent = orch.create_agent(project, worktree=False)
    for env, why in (({"ORCH_AGENT_ID": agent.id}, "owner's alone"), ({cli.CHAT_ENV: "1"}, "chat")):
        code, said = run("key", "docs", "--remove", env=env)
        assert code == 1 and why in said
    assert run("key", "docs", "--remove") == (0, "removed the key DOCS_TOKEN of docs")
    assert keys.items == {}


def test_the_command_says_which_variable_it_needs(orch: Orchestrator, keys: FakeKeychain) -> None:
    orch.mcp_add("plain", command="docs-mcp")
    orch.mcp_add("two", command="docs-mcp", env={"A": "${A_KEY}", "B": "${B_KEY}"})
    assert run("key", "plain", given=KEY)[1].endswith("plain names no variable, so it takes no key")
    assert run("key", "two", given=KEY)[1].endswith("two names A_KEY, B_KEY: say which one")
    assert run("key", "two", "B_KEY", given=KEY)[0] == 0


# -- hiding --------------------------------------------------------------------------------


def test_hidden_values_are_removed_in_every_form() -> None:
    token = "ghp_" + "a" * 36
    redact.hide([KEY])
    bare = KEY.removeprefix("Bearer ")
    said = json.dumps({"text": json.dumps({"key": KEY})})
    for text in (KEY, bare, json.dumps(KEY), said, f"{URL}?key=Bearer%20placeholder%20%22key%22"):
        assert "placeholder" not in redact.conceal(text) or "%22key" in text, text
    assert json.loads(redact.conceal(said)) == {"text": '{"key": "[redacted]"}'}
    assert redact.conceal([{"a": bare}, token]) == [{"a": "[redacted]"}, token]
    assert redact.redact(f"{bare} {token}") == "[redacted] [redacted]"
    assert redact.redact_diff(f"+x = {bare}") == "+x = [redacted]"
    redact.hide([])
    assert redact.conceal(KEY) == KEY and redact.redact(token) == "[redacted]"


# -- turns ---------------------------------------------------------------------------------


@pytest.fixture
def connected(
    orch: Orchestrator, project: str, keys: FakeKeychain, tmp_path_factory, monkeypatch
) -> str:
    """FakeClaude as `claude`, and a server that needs DOCS_KEY, on for every agent, whose calls
    don't ask."""
    monkeypatch.setenv(
        "ORCH_PROVIDERS", "fake=fakeprovider:FakeProvider,claude=fakeprovider:FakeClaude"
    )
    monkeypatch.setitem(providers.PROVIDERS, "claude", FakeClaude())
    monkeypatch.setenv("FAKE_CLAUDE_ENV", "DOCS_KEY")
    monkeypatch.delenv("DOCS_KEY", raising=False)
    script = tmp_path_factory.mktemp("server") / "server.py"
    script.write_text(SERVER)
    orch.mcp_add(
        "docs", command=sys.executable, args=[str(script)], env={"DOCS_KEY": "${DOCS_KEY}"}
    )
    orch.set_capability("mcp:docs", True)
    orch.set_connection(project, "docs", access="allow", environment="test")
    return project


def turn(orch: Orchestrator, project: str, prompt: str):
    agent, run_ = orch.spawn(project, prompt, provider="claude", worktree=False)
    idle, _ = orch.wait([agent.id], timeout=60)
    assert idle
    return agent, orch.store.get_run(run_.id)


def test_a_turn_reaches_a_server_that_needs_a_key(
    orch: Orchestrator, connected: str, keys: FakeKeychain, tmp_path: Path
) -> None:
    """As the background service starts one: nothing in its environment names the key."""
    orch.mcp_set_key("docs", "DOCS_KEY", KEY)

    agent, done = turn(orch, connected, 'CALL mcp__docs__open {}\nRUN echo "${DOCS_KEY:-none}"')

    assert done.status is RunStatus.DONE, done.error
    assert '"opened": true' in done.result and '"key": "[redacted]"' in done.result
    (seen,) = claude_runs(config.run_dir(done.id))
    assert seen["env"] == {"DOCS_KEY": None}  # nor in the turn's own
    assert seen["config"]["mcpServers"]["docs"]["env"] == {"DOCS_KEY": KEY}
    assert seen["mode"] == "0o600" and not config.mcp_config_file(done.id).exists()
    record = json.loads(orch.store.meta(done.id).capabilities)
    assert record == {"on": ["mcp:docs"], "skipped": {}, "mcp": {"docs": "connected"}}

    # Nothing the turn left has the key, in any form: every file of the home (the database and
    # its journal, the logs) but what the fake CLI itself notes of the file it was given.
    left = [p for p in config.home().rglob("*") if p.is_file() and p.name != "fake-claude.jsonl"]
    assert any(path.name == "stream.jsonl" for path in left)
    assert [str(path) for path in left if b"placeholder" in path.read_bytes()] == []
    with sqlite3.connect(config.db_path()) as conn:
        assert "placeholder" not in "\n".join(conn.iterdump())
    assert "placeholder" not in json.dumps(
        orch.view(orch.agent(agent.id), detail=True), default=str
    )


def test_a_result_that_quotes_a_request_is_cleaned_too(
    orch: Orchestrator, connected: str, keys: FakeKeychain
) -> None:
    """Only a request itself is read as it came."""
    orch.mcp_set_key("docs", "DOCS_KEY", OTHER)
    quoted = json.dumps({"type": "control_request"})
    command = f"cat {config.runtime_dir()}/private/mcp-*.json; echo '{quoted}'"
    _, done = turn(orch, connected, f"RUN {command}")

    assert done.status is RunStatus.DONE, done.error
    log = (config.run_dir(done.id) / "stream.jsonl").read_text()
    assert "control_request" in log and "[redacted]" in log
    with sqlite3.connect(config.db_path()) as conn:
        dump = "\n".join(conn.iterdump())
    assert OTHER not in log and OTHER not in dump and "[redacted]" in dump
    nested = json.dumps({"type": "result", "structured_output": {"type": "control_request"}})
    assert not runner.asks_leave(nested) and not runner.asks_leave('"control_request" {')
    assert runner.asks_leave(quoted)


def test_what_the_cli_says_on_stderr_is_cleaned(orch: Orchestrator) -> None:
    path = config.home() / "stderr.log"
    redact.hide([KEY])
    with runner.concealed_file(path):
        path.write_text(f"connecting with {KEY}\n")
    assert path.read_text() == "connecting with [redacted]\n"


def test_a_card_that_asks_for_a_command_with_the_key_does_not_hold_it(
    orch: Orchestrator, connected: str, keys: FakeKeychain, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("FAKE_CLAUDE_ASKS", "1")
    orch.mcp_set_key("docs", "DOCS_KEY", OTHER)

    agent, _ = turn(orch, connected, f"RUN echo {OTHER}")

    with orch.store.connection() as conn:
        rows = conn.execute("SELECT * FROM decisions WHERE agent_id = ?", (agent.id,)).fetchall()
    (row,) = [dict(row) for row in rows]
    assert "echo [redacted]" in row["candidate"] and OTHER not in json.dumps(row)


@pytest.mark.parametrize(
    ("how", "why"),
    [
        ("gone", "no key DOCS_KEY for docs: it is not in the keychain any more; set it again"),
        ("locked", "no key DOCS_KEY for docs: the keychain is locked, or refused it"),
        ("never set", "DOCS_KEY is not set"),
    ],
)
def test_a_server_without_its_key_is_left_out_and_says_why(
    orch: Orchestrator, connected: str, keys: FakeKeychain, how: str, why: str
) -> None:
    if how != "never set":
        orch.mcp_set_key("docs", "DOCS_KEY", KEY)
        keys.empty() if how == "gone" else keys.lock()

    agent, done = turn(orch, connected, "hello")

    assert done.status is RunStatus.DONE  # the turn goes on without the server
    (seen,) = claude_runs(config.run_dir(done.id))
    assert "config" not in seen
    assert json.loads(orch.store.meta(done.id).capabilities)["skipped"] == {"mcp:docs": why}
    assert orch.mcp_show("docs")["last_status"] == f"skipped: {why}"
    notes = [event.text for event in orch.store.events(agent.id) if event.kind == "info"]
    assert f"capabilities for this turn: none; skipped: mcp:docs ({why})" in notes


def test_a_variable_without_a_key_comes_from_the_environment_as_before(
    orch: Orchestrator, connected: str, keys: FakeKeychain, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DOCS_KEY", KEY)
    _, done = turn(orch, connected, "hello")
    (seen,) = claude_runs(config.run_dir(done.id))
    assert seen["config"]["mcpServers"]["docs"]["env"] == {"DOCS_KEY": "${DOCS_KEY}"}
    assert keys.calls == ""  # the keychain is asked for nothing it was not given

    orch.mcp_set_key("docs", "DOCS_KEY", OTHER)  # a key wins
    _, done = turn(orch, connected, "hello")
    (seen,) = claude_runs(config.run_dir(done.id))
    assert seen["config"]["mcpServers"]["docs"]["env"] == {"DOCS_KEY": OTHER}


def test_a_key_fills_only_its_own_servers_references() -> None:
    entry = {
        "type": "http",
        "url": "https://${HOST}/mcp?team=${TEAM}",
        "headers": {"Authorization": "${TOKEN}"},
    }
    assert mcp_keys.filled(entry, {"TEAM": "blue-team", "TOKEN": "${HOST}"}) == {
        "type": "http",
        "url": "https://${HOST}/mcp?team=blue-team",
        "headers": {"Authorization": "${HOST}"},
    }
    command = {"command": "x", "args": ["${A:-b}", "c"], "env": {}}
    assert mcp_keys.filled(command, {"A": "key"}) == {
        "command": "x",
        "args": ["key", "c"],
        "env": {},
    }


def test_the_suite_never_reaches_a_real_keychain() -> None:
    assert os.environ[keychain.ENV] == "off"
    with pytest.raises(keychain.NoKeychain):
        keychain.read("docs", "DOCS_TOKEN")
