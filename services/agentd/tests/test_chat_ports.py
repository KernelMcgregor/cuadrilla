"""Each chat's ports, the servers found on them, and who holds one that is taken. The servers
are fake: a Python process that listens and does nothing else."""

from __future__ import annotations

import os
import socket
import subprocess
import sys
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import anyio
import pytest
from starlette.testclient import TestClient

from agentd import chat_ports, devserver, git, listeners, runner
from agentd.core import launcher
from agentd.errors import OrchestratorError
from agentd.models import Agent
from agentd.providers.base import Invocation
from agentd.service import Orchestrator
from agentd.web import app as web

# Chats on Auto run as one team, without a pick (conftest.team_chats).
pytestmark = pytest.mark.usefixtures("team_chats")

LISTEN = """
import socket, sys, time
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(('127.0.0.1', int(sys.argv[1]))); s.listen(); print('up', flush=True); time.sleep(120)
"""
MARKS = ("ORCH_CHAT", "ORCH_PORTS", "ORCH_AGENT_ID", "PORT")

Serve = Callable[..., subprocess.Popen]


@pytest.fixture(autouse=True)
def no_marks(monkeypatch: pytest.MonkeyPatch) -> None:
    """The suite may run in an agent's turn, which has a chat's variables."""
    for name in MARKS:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(launcher, "launch", lambda store, run: None)


@pytest.fixture(autouse=True)
def own_ports(own_ports: None, monkeypatch: pytest.MonkeyPatch) -> None:
    """The second half of the worker's ports: the first may hold ports that the dev servers of
    other tests just closed, which cannot be taken for a while (TIME_WAIT)."""
    monkeypatch.setattr(chat_ports, "FIRST", chat_ports.FIRST + 200)


@pytest.fixture
def serve() -> Iterator[Serve]:
    started = []

    def start(port: int, env: dict[str, str] | None = None, cwd: Path | str | None = None):
        proc = subprocess.Popen(
            [sys.executable, "-c", LISTEN, str(port)],
            env={**os.environ, **(env or {})},
            cwd=cwd,
            stdout=subprocess.PIPE,
            text=True,
        )
        started.append(proc)
        assert proc.stdout.readline() == "up\n"
        return proc

    yield start
    for proc in started:
        end(proc)


def end(proc: subprocess.Popen) -> None:
    proc.kill()
    proc.wait()
    proc.stdout.close()


def chat(orch: Orchestrator, project: str, message: str = "Fix the login") -> str:
    return orch.start_chat(project, message)["chat"]["id"]


def port_of(orch: Orchestrator, chat_id: str) -> int:
    return int(orch.chat_environment(chat_id)["PORT"])


def notes(orch: Orchestrator, project: str, chat_id: str) -> list[str]:
    entries = orch.chat_record(project, chat_id)["entries"]
    return [entry["text"] for entry in entries if entry["kind"] == "note"]


# -- the ranges ------------------------------------------------------------------------


def test_each_chat_has_a_range_of_its_own_and_keeps_it(orch: Orchestrator, project: str) -> None:
    one, two = chat(orch, project), chat(orch, project, "Write the docs")

    first, second = orch.chat_environment(one), orch.chat_environment(two)

    start = int(first["PORT"])
    assert first == {
        "ORCH_CHAT": one,
        "PORT": str(start),
        "ORCH_PORTS": f"{start}-{start + chat_ports.SIZE - 1}",
    }
    assert abs(int(second["PORT"]) - start) >= chat_ports.SIZE
    assert orch.chat_environment(one) == first
    views = {view["id"]: view["ports"] for view in orch.chat_list(project)}
    assert views[one] == {"first": start, "last": start + chat_ports.SIZE - 1}


def test_a_chats_agents_share_its_range(orch: Orchestrator, project: str) -> None:
    lead = chat(orch, project)
    worker = orch.create_agent(project, name="worker", parent_id=lead)
    assert orch.chat_environment(worker.id) == orch.chat_environment(lead)


def test_a_range_with_a_port_in_use_is_left_out(
    orch: Orchestrator, project: str, serve: Serve
) -> None:
    taken = chat_ports.FIRST + 3
    serve(taken)
    assert port_of(orch, chat(orch, project)) > taken


def test_an_archived_or_deleted_chat_gives_its_range_back(orch: Orchestrator, project: str) -> None:
    one, two = chat(orch, project), chat(orch, project, "Write the docs")
    first = port_of(orch, one)
    port_of(orch, two)
    for run in orch.store.active_runs():
        orch.store.delete_run(run.id)

    orch.archive_chat(project, one)
    assert one not in chat_ports.ranges(orch.store)
    orch.delete_chat(project, two, confirm=True)
    assert chat_ports.ranges(orch.store) == {}

    assert port_of(orch, chat(orch, project, "Another")) == first


def test_without_a_range_left_a_chat_still_has_its_mark(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(chat_ports, "LAST", chat_ports.FIRST + chat_ports.SIZE - 1)
    # Whatever a server of another test just closed: the one range there is must be free.
    monkeypatch.setattr(devserver, "is_free", lambda port: True)
    port_of(orch, chat(orch, project))
    late = chat(orch, project, "Write the docs")
    assert orch.chat_environment(late) == {"ORCH_CHAT": late}


def test_a_turn_gets_its_chats_ports_not_those_it_inherits(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PORT", "8787")
    monkeypatch.setenv("ORCH_CHAT", "another-chat")
    lead = orch.agent(chat(orch, project))
    ports = chat_ports.environment(orch.store, lead.id)

    env = runner._child_env(Invocation(argv=["x"], stdin=""), lead, "token", ports)

    assert {name: env[name] for name in ports} == ports
    assert env["ORCH_CHAT"] == lead.id and env["PORT"] != "8787"


# -- the servers -----------------------------------------------------------------------


def test_a_server_is_found_reported_once_and_forgotten(
    orch: Orchestrator, project: str, serve: Serve
) -> None:
    lead = chat(orch, project)
    env = orch.chat_environment(lead)
    port = int(env["PORT"])
    proc = serve(port, {**env, "ORCH_AGENT_ID": lead})

    seen = orch.detect_servers()
    orch.detect_servers()

    [server] = orch.running_servers()
    assert (server["chat"], server["project"], server["port"]) == (lead, project, port)
    assert (server["started_by"], server["pid"]) == (lead, proc.pid)
    assert server["url"] == f"http://localhost:{port}"
    [view] = orch.chat_list(project)
    assert [each["port"] for each in view["servers"]] == [port]
    name = orch.agent(lead).name
    assert notes(orch, project, lead) == [f"Server up on port {port}, started by {name}."]

    end(proc)
    orch.detect_servers(seen)
    assert orch.running_servers() == []


def test_a_server_from_a_terminal_is_yours_also_outside_the_range(
    orch: Orchestrator, project: str, serve: Serve
) -> None:
    lead = chat(orch, project)
    port = chat_ports.FIRST + 150
    serve(port, orch.chat_environment(lead))

    orch.detect_servers()

    assert [(s["port"], s["started_by"]) for s in orch.running_servers()] == [(port, "user")]
    assert notes(orch, project, lead) == [f"Server up on port {port}, started by you."]


def test_a_server_without_the_mark_is_found_by_the_chats_worktree(
    orch: Orchestrator, project: str, repo: Path, serve: Serve
) -> None:
    agent: Agent = orch.create_agent(project, name="one")
    git.add_worktree(repo, agent.cwd, agent.branch, "main")
    orch.chat_environment(agent.id)
    port = chat_ports.FIRST + 150
    serve(port, cwd=agent.cwd)
    serve(port + 1, cwd=repo)  # the main checkout is nobody's

    orch.detect_servers()

    assert [(s["chat"], s["port"], s["started_by"]) for s in orch.running_servers()] == [
        (agent.id, port, None)
    ]


def test_ports_the_system_gives_out_are_not_reported(
    orch: Orchestrator, project: str, serve: Serve, monkeypatch: pytest.MonkeyPatch
) -> None:
    env = orch.chat_environment(chat(orch, project))
    port = int(env["PORT"])
    monkeypatch.setattr(listeners, "given_ports", lambda: (port, port))
    serve(port, env)
    orch.detect_servers()
    assert orch.running_servers() == []


def test_a_look_that_fails_or_finds_the_same_changes_nothing(
    orch: Orchestrator, project: str, serve: Serve, monkeypatch: pytest.MonkeyPatch
) -> None:
    env = orch.chat_environment(chat(orch, project))
    serve(int(env["PORT"]), env)
    orch.detect_servers()

    monkeypatch.setattr(listeners, "listening", lambda: None)
    assert orch.detect_servers() is None
    assert len(orch.running_servers()) == 1

    same = frozenset({(1, 1)})
    monkeypatch.setattr(listeners, "listening", lambda: same)
    monkeypatch.setattr(chat_ports, "sync", lambda *args: pytest.fail("looked again"))
    assert orch.detect_servers(same) == same


def test_a_server_that_cannot_be_traced_for_once_stays(
    orch: Orchestrator, project: str, serve: Serve, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = chat(orch, project)
    env = orch.chat_environment(lead)
    proc = serve(int(env["PORT"]), env)
    orch.detect_servers()

    with monkeypatch.context() as patch:
        patch.setattr(listeners, "variables", lambda pids, names: {})
        orch.detect_servers()
        assert len(orch.running_servers()) == 1
    orch.detect_servers()
    assert len(notes(orch, project, lead)) == 1

    end(proc)
    orch.detect_servers()
    assert orch.running_servers() == []


def test_nothing_is_looked_for_while_no_chat_has_ports(
    orch: Orchestrator, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(listeners, "listening", lambda: pytest.fail("looked"))
    assert orch.detect_servers() is None


def test_the_web_server_keeps_looking(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[Any] = []

    def detect(self: Orchestrator, seen: Any = None) -> Any:
        calls.append(seen)
        if len(calls) == 1:
            raise OSError("a locked database")
        return "what listens"

    monkeypatch.setattr(Orchestrator, "detect_servers", detect)
    monkeypatch.setattr(web, "SERVERS_EVERY", 0.01)

    async def main() -> None:
        async with anyio.create_task_group() as tasks:
            tasks.start_soon(web.watch_servers)
            with anyio.fail_after(30):
                while len(calls) < 3:
                    await anyio.sleep(0.01)
            tasks.cancel_scope.cancel()

    anyio.run(main)
    assert calls[:3] == [None, None, "what listens"]


# -- a port that is taken --------------------------------------------------------------


def test_who_holds_a_port(orch: Orchestrator, project: str, serve: Serve) -> None:
    lead = chat(orch, project)
    env = orch.chat_environment(lead)
    port = int(env["PORT"])
    assert orch.port_holder(port) is None

    serve(port, env)
    holder = orch.port_holder(port)
    assert (holder["chat"], holder["title"], holder["started_by"]) == (
        lead,
        "Fix the login",
        "user",
    )

    other = serve(port + 1)
    holder = orch.port_holder(port + 1)
    assert (holder["chat"], holder["pid"]) == (None, other.pid)


def test_a_dev_server_says_which_chat_holds_its_port(
    orch: Orchestrator, project: str, repo: Path, serve: Serve
) -> None:
    holder = chat(orch, project)
    env = orch.chat_environment(holder)
    port = int(env["PORT"])
    serve(port, env)
    agent = orch.create_agent(project, name="one")
    git.add_worktree(repo, agent.cwd, agent.branch, "main")
    folder = Path(agent.cwd) / ".claude"
    folder.mkdir()

    def configure(auto: str) -> None:
        (folder / "launch.json").write_text(
            '{"configurations": [{"name": "web", "runtimeExecutable": "sleep",'
            f' "runtimeArgs": ["60"], "port": {port}, "autoPort": {auto}}}]}}'
        )

    configure("false")
    with pytest.raises(OrchestratorError, match=f"port {port} is in use.*'Fix the login'"):
        orch.dev_server_start(agent.id)

    configure("true")
    started = orch.dev_server_start(agent.id)
    try:
        assert "'Fix the login'" in started["note"]
        # One of its own chat's ports, held from the start though nothing listens there yet.
        assert started["port"] == port_of(orch, agent.id)
        assert orch.port_holder(started["port"])["chat"] == agent.id
    finally:
        orch.dev_server_stop(agent.id)


def test_a_free_port_of_the_chat_is_picked() -> None:
    first = chat_ports.FIRST + 180
    with socket.socket() as other:
        other.bind(("127.0.0.1", first))
        other.listen()
        assert devserver.pick_port(None, {first + 1}, True, range(first, first + 3)) == first + 2


# -- the JSON API ----------------------------------------------------------------------


def test_the_routes(orch: Orchestrator, project: str, serve: Serve) -> None:
    client = TestClient(web.app, base_url="http://localhost")
    lead = chat(orch, project)
    path = f"/api/agents/{lead}/environment"
    reply = client.post(path, json={}, headers={"origin": "http://localhost"})
    env = reply.json()["env"]
    assert env == orch.chat_environment(lead)
    port = int(env["PORT"])
    assert client.get(f"/api/ports/{port}").json() == {"port": port, "holder": None}
    assert client.get("/api/ports/70000").status_code == 400

    serve(port, env)
    orch.detect_servers()
    assert client.get(f"/api/ports/{port}").json()["holder"]["chat"] == lead
    assert [s["port"] for s in client.get("/api/state").json()["servers"]] == [port]


# -- reading the processes -------------------------------------------------------------


def test_a_process_is_traced_to_its_parent(serve: Serve) -> None:
    port = chat_ports.FIRST + 190
    proc = serve(port, {"ORCH_CHAT": "some-chat"}, cwd="/")
    deadline = time.monotonic() + 10
    while (port, proc.pid) not in (listeners.listening() or ()) and time.monotonic() < deadline:
        time.sleep(0.05)
    assert (port, proc.pid) in listeners.listening()
    assert listeners.lineage(proc.pid, listeners.processes())[:2] == [proc.pid, os.getpid()]
    assert listeners.variables([proc.pid], ["ORCH_CHAT", "NOT_SET_HERE"]) == {
        proc.pid: {"ORCH_CHAT": "some-chat"}
    }
    assert listeners.directories([proc.pid]) == {proc.pid: "/"}
