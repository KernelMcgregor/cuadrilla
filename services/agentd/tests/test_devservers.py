"""Dev servers per worktree: the `.claude/launch.json` of a worktree, a port per worktree that
no other dev server or program holds, started on demand and stopped with the task."""

from __future__ import annotations

import contextlib
import json
import os
import signal
import socket
import subprocess
import sys
import time
import urllib.request
from collections.abc import Iterator
from pathlib import Path

import pytest

from agentd import config, devserver, git, launch
from agentd.errors import OrchestratorError
from agentd.models import Agent
from agentd.service import Orchestrator

# A dev server in a few lines: answers every GET with its port and its ORCH_TURN, if any.
# A TCPServer, not an HTTPServer: HTTPServer looks up its host's name (getfqdn) between bind
# and listen, and on CI's macOS runners that lookup takes 35 seconds (#305).
SERVER = """
import http.server, os, socketserver
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = (os.environ['PORT'] + ' ' + os.environ.get('ORCH_TURN', '-')).encode()
        self.send_response(200); self.end_headers(); self.wfile.write(body)
    def log_message(self, *args): pass
class S(socketserver.TCPServer):
    allow_reuse_address = True
S(('127.0.0.1', int(os.environ['PORT'])), H).serve_forever()
"""


def write_launch(worktree: Path | str, *configurations: dict) -> None:
    folder = Path(worktree) / ".claude"
    folder.mkdir(exist_ok=True)
    document = {"version": "0.0.1", "configurations": list(configurations)}
    (folder / "launch.json").write_text(json.dumps(document))


def web(**fields) -> dict:
    return {
        "name": "web",
        "runtimeExecutable": sys.executable,
        "runtimeArgs": ["-c", SERVER],
        **fields,
    }


def with_worktree(orch: Orchestrator, project: str, repo: Path, name: str) -> Agent:
    agent = orch.create_agent(project, name=name)
    git.add_worktree(repo, agent.cwd, agent.branch, "main")
    return agent


# Generous: on a loaded machine (CI's macOS runners) a Python server can take seconds to listen.
def answer(url: str, timeout: float = 30.0) -> str:
    # The test server listens on 127.0.0.1; on macOS, localhost may resolve to ::1 only.
    url = url.replace("//localhost:", "//127.0.0.1:")
    deadline = time.monotonic() + timeout
    while True:
        try:
            with urllib.request.urlopen(url, timeout=1) as response:
                return response.read().decode()
        except OSError as exc:
            if time.monotonic() > deadline:
                logs = {p.name: p.read_text() for p in config.logs_dir().glob("devserver-*.log")}
                raise AssertionError(f"no answer from {url}: {exc}; server logs: {logs}") from exc
            time.sleep(0.05)


def gone(pid: int, timeout: float = 30.0) -> bool:
    """Whether the process group `pid` has ended, as the dev servers judge it (a group of
    unreaped exited processes has ended too, though macOS answers EPERM for it)."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if not devserver._group_alive(pid):
            return True
        time.sleep(0.05)
    return False


@pytest.fixture
def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


@pytest.fixture(autouse=True)
def no_leftover_servers() -> Iterator[None]:
    yield
    with contextlib.suppress(OSError, ValueError):
        for entry in json.loads((devserver.registry_path()).read_text()):
            with contextlib.suppress(ProcessLookupError, PermissionError):
                os.killpg(entry["pid"], signal.SIGKILL)


# -- the launch config ---------------------------------------------------------


def test_a_worktree_without_a_launch_file_has_no_dev_servers(tmp_path: Path) -> None:
    assert launch.read(tmp_path) == []


def test_whether_a_worktree_has_a_launch_file(tmp_path: Path) -> None:
    assert not launch.present(tmp_path)
    assert not launch.present(None)
    (tmp_path / ".claude").mkdir()
    (tmp_path / ".claude" / "launch.json").write_text("{not json")
    # Present even when broken: the error shows when a server is started.
    assert launch.present(tmp_path)


def test_an_agents_view_says_whether_its_worktree_has_a_launch_file(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    with_launch = with_worktree(orch, project, repo, "one")
    without = with_worktree(orch, project, repo, "two")
    write_launch(with_launch.cwd, web())

    views = {view["id"]: view for view in orch.overview()}

    assert views[with_launch.id]["launch_config"] is True
    assert views[without.id]["launch_config"] is False


def test_the_launch_file_reads_as_claude_codes(tmp_path: Path) -> None:
    write_launch(
        tmp_path,
        {
            "name": "app",
            "runtimeExecutable": "npm",
            "runtimeArgs": ["run", "dev", "--", "--port", "${port}"],
            "port": 3000,
            "cwd": "web",
            "env": {"API": "http://localhost:${port}/api"},
            "autoPort": False,
            "url": "http://localhost:${port}/home",
        },
        {"name": "docs", "runtimeExecutable": "make"},
    )
    app, docs = launch.read(tmp_path)

    assert (app.name, app.port, app.auto_port, docs.port, docs.auto_port) == (
        "app",
        3000,
        False,
        None,
        True,
    )
    run = app.resolve(tmp_path, 4100)
    assert run.argv == ["npm", "run", "dev", "--", "--port", "4100"]
    assert run.cwd == tmp_path / "web"
    assert run.env == {"API": "http://localhost:4100/api", "PORT": "4100"}
    assert run.url == "http://localhost:4100/home"
    assert docs.resolve(tmp_path, 4200).url == "http://localhost:4200"


@pytest.mark.parametrize(
    ("configuration", "words"),
    [
        ({"runtimeExecutable": "npm"}, "name"),
        ({"name": "web"}, "runtimeExecutable"),
        ({"name": "web", "runtimeExecutable": "npm", "runtimeArgs": "dev"}, "runtimeArgs"),
        ({"name": "web", "runtimeExecutable": "npm", "port": 70000}, "port"),
        ({"name": "web", "runtimeExecutable": "npm", "env": {"A": 1}}, "env"),
        ({"name": "web", "runtimeExecutable": "npm", "autoPort": "yes"}, "autoPort"),
        ({"name": "web", "runtimeExecutable": "npm", "cwd": "../elsewhere"}, "cwd"),
        ({"name": "web", "runtimeExecutable": "npm", "cwd": "/tmp"}, "cwd"),
    ],
)
def test_a_wrong_field_is_named(tmp_path: Path, configuration: dict, words: str) -> None:
    write_launch(tmp_path, configuration)
    with pytest.raises(OrchestratorError, match=words):
        launch.read(tmp_path)


def test_names_are_unique_and_the_file_is_json(tmp_path: Path) -> None:
    write_launch(tmp_path, web(), web())
    with pytest.raises(OrchestratorError, match="twice"):
        launch.read(tmp_path)
    (tmp_path / ".claude" / "launch.json").write_text("{not json")
    with pytest.raises(OrchestratorError, match="launch.json"):
        launch.read(tmp_path)


# -- ports -------------------------------------------------------------------------


def test_the_preferred_port_when_it_is_free(free_port: int) -> None:
    assert devserver.pick_port(free_port, taken=set(), auto=True) == free_port


def test_a_port_another_program_listens_on_is_skipped(free_port: int) -> None:
    with socket.socket() as other:
        other.bind(("127.0.0.1", free_port))
        other.listen()
        port = devserver.pick_port(free_port, taken=set(), auto=True)
        assert port != free_port and 0 < port < 65536
        with pytest.raises(devserver.DevServerError, match=f"port {free_port} is in use"):
            devserver.pick_port(free_port, taken=set(), auto=False)


def test_a_port_another_dev_server_holds_is_skipped(free_port: int) -> None:
    assert devserver.pick_port(free_port, taken={free_port}, auto=True) != free_port
    with pytest.raises(devserver.DevServerError, match="in use"):
        devserver.pick_port(free_port, taken={free_port}, auto=False)


def test_no_preferred_port_means_any_free_one() -> None:
    port = devserver.pick_port(None, taken=set(), auto=True)
    assert 0 < port < 65536 and not devserver.listened_on(port)


# -- lifecycle -----------------------------------------------------------------------


def test_two_worktrees_with_one_config_run_side_by_side(
    orch: Orchestrator, project: str, repo: Path, free_port: int
) -> None:
    one = with_worktree(orch, project, repo, "one")
    two = with_worktree(orch, project, repo, "two")
    for agent in (one, two):
        write_launch(agent.cwd, web(port=free_port))

    first = orch.dev_server_start(one.id)
    second = orch.dev_server_start(two.id)

    assert first["port"] == free_port and second["port"] != free_port
    assert answer(first["url"]) == f"{free_port} -"
    assert answer(second["url"]) == f"{second['port']} -"
    assert {(entry["agent"], entry["name"]) for entry in orch.dev_servers()} == {
        (one.id, "web"),
        (two.id, "web"),
    }
    assert [entry["port"] for entry in orch.dev_servers(two.id)] == [second["port"]]


def test_starting_again_returns_the_running_server(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    agent = with_worktree(orch, project, repo, "one")
    write_launch(agent.cwd, web())
    first = orch.dev_server_start(agent.id)
    assert orch.dev_server_start(agent.id, "web") == first
    assert len(orch.dev_servers()) == 1


def test_stop_ends_the_process_group_and_forgets_the_server(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    agent = with_worktree(orch, project, repo, "one")
    write_launch(agent.cwd, web())
    started = orch.dev_server_start(agent.id)
    answer(started["url"])

    stopped = orch.dev_server_stop(agent.id)

    assert [entry["pid"] for entry in stopped] == [started["pid"]]
    assert gone(started["pid"]) and orch.dev_servers() == []


def test_a_server_that_died_is_forgotten(orch: Orchestrator, project: str, repo: Path) -> None:
    agent = with_worktree(orch, project, repo, "one")
    write_launch(agent.cwd, web())
    started = orch.dev_server_start(agent.id)
    os.killpg(started["pid"], signal.SIGKILL)
    assert gone(started["pid"])

    assert orch.dev_servers() == []
    assert orch.dev_server_start(agent.id)["pid"] != started["pid"]


def test_a_group_that_answers_eperm_has_ended_only_when_its_leader_is_a_zombie(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """macOS answers EPERM for a group of exited, unreaped processes; another user's running
    group answers EPERM too."""

    def eperm(pid: int, sig: int) -> None:
        raise PermissionError(1, "Operation not permitted")

    zombie = subprocess.Popen([sys.executable, "-c", "pass"], start_new_session=True)
    running = subprocess.Popen(
        [sys.executable, "-c", "import time; time.sleep(30)"], start_new_session=True
    )
    try:
        deadline = time.monotonic() + 30
        while not devserver._ended(zombie.pid) and time.monotonic() < deadline:
            time.sleep(0.05)  # exited, and not reaped: a zombie
        monkeypatch.setattr(os, "killpg", eperm)

        assert not devserver._group_alive(zombie.pid)
        assert devserver._group_alive(running.pid)
    finally:
        monkeypatch.undo()
        running.kill()
        running.wait()
        zombie.wait()


def test_a_process_that_got_a_servers_pid_later_is_left_alone(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    """After a reboot or a long uptime, the recorded pid may be another program's."""
    agent = with_worktree(orch, project, repo, "one")
    other = subprocess.Popen(
        [sys.executable, "-c", "import time; time.sleep(30)"], start_new_session=True
    )
    try:
        entry = {"agent": agent.id, "name": "web", "pid": other.pid, "port": 1, "since": "then"}
        devserver.registry_path().write_text(json.dumps([entry]))

        assert orch.dev_server_stop(agent.id) == []
        assert orch.dev_servers() == []
        assert other.poll() is None
    finally:
        other.kill()
        other.wait()


def test_a_clock_step_does_not_make_a_running_server_another_process(
    orch: Orchestrator, project: str, repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """On Linux, ps works a start time out from the clock: when the clock is set, the time it
    shows for a running process moves (#457)."""
    agent = with_worktree(orch, project, repo, "one")
    write_launch(agent.cwd, web())
    monkeypatch.setattr(devserver, "start_mark", lambda pid: f"boot {pid}")
    started = orch.dev_server_start(agent.id)
    monkeypatch.setattr(devserver, "started_at", lambda pid: "Thu Jan  1 00:00:01 1970")

    stopped = orch.dev_server_stop(agent.id)

    assert [entry["pid"] for entry in stopped] == [started["pid"]]
    assert gone(started["pid"]) and orch.dev_servers() == []


def test_a_start_mark_tells_a_later_process_of_the_same_pid_apart(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(devserver, "_group_alive", lambda pid: True)
    monkeypatch.setattr(devserver, "started_at", lambda pid: "then")
    monkeypatch.setattr(devserver, "start_mark", lambda pid: "boot 2")
    assert devserver.alive(7, "then", "boot 2")
    assert not devserver.alive(7, "then", "boot 1")
    # Recorded by older code, without a mark: the start time decides.
    assert devserver.alive(7, "then")
    assert not devserver.alive(7, "before")
    # The leader is gone, its group is not.
    monkeypatch.setattr(devserver, "start_mark", lambda pid: "")
    monkeypatch.setattr(devserver, "started_at", lambda pid: "")
    assert devserver.alive(7, "then", "boot 1")


def test_a_start_mark_is_read_from_proc(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    boot = tmp_path / "sys" / "kernel" / "random"
    boot.mkdir(parents=True)
    (boot / "boot_id").write_text("some-boot\n")
    (tmp_path / "7").mkdir()
    # The name, in parentheses, may hold spaces and parentheses; the start is field 22.
    fields = " ".join(["S", *(str(number) for number in range(4, 53))])
    (tmp_path / "7" / "stat").write_text(f"7 (a (b) c) {fields}\n")
    monkeypatch.setattr(devserver, "PROC", tmp_path)

    assert devserver.start_mark(7) == "some-boot 22"
    assert devserver.start_mark(8) == ""


@pytest.mark.skipif(not Path("/proc/self/stat").exists(), reason="reads /proc")
def test_a_running_process_keeps_its_start_mark() -> None:
    mark = devserver.start_mark(os.getpid())
    assert mark and devserver.start_mark(os.getpid()) == mark


def test_a_turns_mark_is_not_passed_on(
    orch: Orchestrator, project: str, repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A turn's end kills the processes that carry its mark; a dev server outlives turns."""
    monkeypatch.setenv("ORCH_TURN", "some-turn")
    agent = with_worktree(orch, project, repo, "one")
    write_launch(agent.cwd, web())
    started = orch.dev_server_start(agent.id)
    assert answer(started["url"]).endswith(" -")


def test_start_needs_a_config_and_a_worktree(orch: Orchestrator, project: str, repo: Path) -> None:
    agent = with_worktree(orch, project, repo, "one")
    with pytest.raises(OrchestratorError, match="launch.json"):
        orch.dev_server_start(agent.id)
    write_launch(agent.cwd, web())
    with pytest.raises(OrchestratorError, match="no dev server named api"):
        orch.dev_server_start(agent.id, "api")
    missing = orch.create_agent(project, name="two")  # its worktree is made by its first turn
    with pytest.raises(OrchestratorError, match="worktree"):
        orch.dev_server_start(missing.id)


def test_archiving_the_agent_stops_its_servers(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    agent = with_worktree(orch, project, repo, "one")
    other = with_worktree(orch, project, repo, "two")
    for each in (agent, other):
        write_launch(each.cwd, web())
    started = orch.dev_server_start(agent.id)
    kept = orch.dev_server_start(other.id)

    orch.archive(agent.id, confirm=True)

    assert gone(started["pid"])
    assert [entry["pid"] for entry in orch.dev_servers()] == [kept["pid"]]
    with pytest.raises(OrchestratorError, match="archived"):
        orch.dev_server_start(agent.id)


def test_removing_the_agent_stops_its_servers(
    orch: Orchestrator, project: str, repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent = with_worktree(orch, project, repo, "one")
    write_launch(agent.cwd, web())
    started = orch.dev_server_start(agent.id)
    # Archived while the archive did not stop servers (an older version).
    with monkeypatch.context() as patch:
        patch.setattr(Orchestrator, "dev_server_stop", lambda self, *args: [])
        orch.archive(agent.id, confirm=True)
    assert not gone(started["pid"], timeout=0.2)

    orch.remove(agent.id)

    assert gone(started["pid"]) and orch.dev_servers() == []
    assert not Path(agent.cwd).exists()
