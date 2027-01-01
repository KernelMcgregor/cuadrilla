"""What a project runs to be tried (run_commands.py): found in its repositories' files, kept once
confirmed, and run by each chat in its own worktree and on its own ports."""

from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path

import pytest
from starlette.testclient import TestClient

from agentd import chat_ports, git, owner, run_commands, runner
from agentd.core import launcher
from agentd.errors import OrchestratorError
from agentd.models import Project
from agentd.service import Orchestrator
from agentd.web import app as web

pytestmark = pytest.mark.usefixtures("team_chats")

WEB = {"repo": "", "name": "web", "command": "pnpm dev", "port": None}


@pytest.fixture(autouse=True)
def quiet(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("ORCH_CHAT", "ORCH_PORTS", "ORCH_AGENT_ID", "ORCH_RUN", "PORT"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(launcher, "launch", lambda store, run: None)


def found(root: Path) -> list[str]:
    taken, _ = run_commands.detect(Project("my-app", str(root), "", "fake", ""))
    return [each.command for each in taken]


def listening(port: int) -> socket.socket:
    held = socket.socket()
    held.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    held.bind(("127.0.0.1", port))
    held.listen()
    return held


# -- finding them ----------------------------------------------------------------------


@pytest.mark.parametrize(
    ("files", "commands"),
    [
        ({}, []),
        (
            {"package.json": '{"scripts": {"build": "x", "start": "y", "dev": "z"}}'},
            ["npm run dev"],
        ),
        ({"package.json": '{"scripts": {"start": "y"}}', "yarn.lock": ""}, ["yarn start"]),
        ({"package.json": '{"scripts": {"dev": "z"}}', "pnpm-lock.yaml": ""}, ["pnpm dev"]),
        (
            {"package.json": '{"packageManager": "bun@1.2", "scripts": {"dev": "z"}}'},
            ["bun run dev"],
        ),
        ({"package.json": '{"scripts": {"build": "x"}}'}, []),
        ({"package.json": "{not json"}, []),
        ({"package.json": '["scripts"]'}, []),
        (
            {"Procfile": "release: ./migrate\nweb: gunicorn app\nworker: rq worker\n"},
            ["gunicorn app", "rq worker"],
        ),
        # The Procfile of production gives way to the script of development; Procfile.dev doesn't.
        (
            {"Procfile": "web: node server.js", "package.json": '{"scripts": {"dev": "z"}}'},
            ["npm run dev"],
        ),
        (
            {"Procfile.dev": "web: bin/rails s", "package.json": '{"scripts": {"dev": "z"}}'},
            ["bin/rails s"],
        ),
        ({"Makefile": "DEV := 1\nbuild:\n\tgo build\nrun: build\n\t./app\n"}, ["make run"]),
        ({"Makefile": "dev := 1\n"}, []),
        ({"manage.py": ""}, ["python manage.py runserver $PORT"]),
        (
            {
                "pyproject.toml": '[project]\ndependencies = ["fastapi[standard]>=0.1"]',
                "uv.lock": "",
            },
            ["uv run fastapi dev --port $PORT"],
        ),
        (
            {"pyproject.toml": '[project]\ndependencies = ["Flask"]', "poetry.lock": ""},
            ["poetry run flask run --port $PORT"],
        ),
        ({"pyproject.toml": "not toml ["}, []),
        ({"docker-compose.yml": "services:"}, ["docker compose up"]),
        ({"compose.yaml": "services:"}, ["docker compose up"]),
    ],
)
def test_a_repository_says_what_it_runs(
    tmp_path: Path, files: dict[str, str], commands: list[str]
) -> None:
    for name, text in files.items():
        (tmp_path / name).write_text(text)
    assert found(tmp_path) == commands


def test_a_launch_file_comes_first_as_a_line_for_the_shell(tmp_path: Path) -> None:
    (tmp_path / "package.json").write_text('{"scripts": {"dev": "vite"}}')
    (tmp_path / ".claude").mkdir()
    config = {
        "name": "site",
        "runtimeExecutable": "npm",
        "runtimeArgs": ["run", "dev", "--", "--port=${port}", "a b"],
        "port": 3000,
        "cwd": "app",
        "env": {"API": "http://localhost:${port}/api"},
    }
    launch = tmp_path / ".claude" / "launch.json"
    launch.write_text(json.dumps({"configurations": [config]}))

    taken, every = run_commands.detect(Project("my-app", str(tmp_path), "", "fake", ""))

    line = "cd app && API=http://localhost:$PORT/api npm run dev -- --port=$PORT 'a b'"
    assert taken == [run_commands.Command("", "my-app", line, 3000)]
    assert [each.command for each in every] == [line, "npm run dev"]
    assert every[1].name == "my-app 2"

    launch.write_text("{not json")
    assert found(tmp_path) == ["npm run dev"]


@pytest.fixture
def folder(tmp_path: Path, orch: Orchestrator) -> Path:
    """A folder of two repositories, each with something to run, and a compose file beside them."""
    path = tmp_path / "shop"
    for name, port in (("backend", 3000), ("frontend", 3000)):
        subprocess.run(["git", "init", "-q", "-b", "main", str(path / name)], check=True)
        config = {"name": name, "runtimeExecutable": "pnpm", "runtimeArgs": ["dev"], "port": port}
        (path / name / ".claude").mkdir()
        (path / name / ".claude" / "launch.json").write_text(
            json.dumps({"configurations": [config]})
        )
        who = ("-c", "user.name=t", "-c", "user.email=t@example.com")
        git.git(path / name, "add", "-A")
        git.git(path / name, *who, "commit", "-q", "-m", "one")
    (path / "compose.yml").write_text("services:")
    orch.add_project(str(path), "shop", "fake")
    return path


def test_each_repository_of_a_folder_has_its_own(orch: Orchestrator, folder: Path) -> None:
    read = orch.project_commands("shop")

    assert (read["confirmed"], read["repos"]) == (False, ["", "backend", "frontend"])
    # Both ask for 3000: the second gets one of the chat's.
    assert [(each["repo"], each["name"], each["port"]) for each in read["commands"]] == [
        ("backend", "backend", 3000),
        ("frontend", "frontend", None),
    ]
    # What the folder itself has may start the others: it is only offered.
    assert read["detected"][0]["command"] == "docker compose up"
    # What is found can be confirmed as it is.
    kept = orch.confirm_project_commands("shop", read["commands"])
    assert kept["confirmed"] and kept["commands"] == read["commands"]


def test_the_processes_of_a_procfile_are_told_apart(orch: Orchestrator, folder: Path) -> None:
    (folder / "backend" / ".claude" / "launch.json").unlink()
    (folder / "backend" / "Procfile").write_text("web: a\nworker: b\n")
    names = [each["name"] for each in orch.project_commands("shop")["commands"]]
    assert names == ["backend web", "backend worker", "frontend"]


# -- confirming them -------------------------------------------------------------------


def test_what_is_confirmed_stays_until_it_is_forgotten(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    (repo / "package.json").write_text('{"scripts": {"dev": "vite"}}')
    assert orch.project_commands(project)["commands"][0]["command"] == "npm run dev"

    edited = {**WEB, "name": " web ", "command": " npm run dev:mock ", "port": 5173}
    orch.confirm_project_commands(project, [edited])
    (repo / "package.json").write_text('{"scripts": {"start": "vite"}}')
    read = orch.project_commands(project)
    assert read["confirmed"]
    assert read["commands"] == [{**WEB, "command": "npm run dev:mock", "port": 5173}]

    orch.confirm_project_commands(project, [])  # it runs nothing: that is an answer too
    assert orch.project_commands(project)["confirmed"]

    read = orch.confirm_project_commands(project, None)
    assert not read["confirmed"] and read["commands"][0]["command"] == "npm run start"


@pytest.mark.parametrize(
    ("commands", "why"),
    [
        ("pnpm dev", "must be a list"),
        ([{**WEB, "shell": "zsh"}], "unknown: shell"),
        ([{**WEB, "command": 1}], "must be texts"),
        ([{**WEB, "repo": "../other"}], "has no repository ../other"),
        ([{**WEB, "name": "  "}], "needs a name"),
        ([{**WEB, "command": ""}], "web needs a command"),
        ([{**WEB, "command": "a\nb"}], "on one line"),
        ([{**WEB, "port": 0}], "from 1 to 65535"),
        ([{**WEB, "port": True}], "from 1 to 65535"),
        ([WEB, WEB], "Two run commands are named web"),
        ([{**WEB, "port": 3000}, {**WEB, "name": "api", "port": 3000}], "both have the port 3000"),
        ([{**WEB, "name": str(n)} for n in range(11)], "10 run commands at most"),
    ],
)
def test_a_command_that_cannot_be_kept_says_why(
    orch: Orchestrator, project: str, commands: object, why: str
) -> None:
    with pytest.raises(OrchestratorError, match=why):
        orch.confirm_project_commands(project, commands)
    assert not orch.project_commands(project)["confirmed"]


def test_they_go_with_the_project(orch: Orchestrator, project: str) -> None:
    orch.confirm_project_commands(project, [WEB])
    orch.store.delete_project(project)
    assert run_commands.confirmed(orch.store, project) is None


def test_agents_are_told_of_the_confirmed_ones(orch: Orchestrator, folder: Path) -> None:
    project = orch.project("shop")
    assert run_commands.brief(orch.store, project) == ""
    orch.confirm_project_commands("shop", orch.project_commands("shop")["commands"])
    told = run_commands.brief(orch.store, project)
    assert "`pnpm dev` in `backend`, `pnpm dev` in `frontend`" in told
    assert "say in the chat" in told
    agent = orch.agent(orch.start_chat("shop", "Hello")["chat"]["id"])
    role = runner.roles.load("worker")
    prompt = runner.system_prompt(agent, project, role, bot_coauthor=False, runs=told)
    assert told in prompt.split("## Context")[1]


# -- running them ----------------------------------------------------------------------


def chat(orch: Orchestrator, project: str) -> tuple[str, Path]:
    """A chat whose worktree is there, as after its first turn began."""
    lead = orch.start_chat(project, "Fix the login")["chat"]["id"]
    cwd = Path(orch.agent(lead).cwd)
    cwd.mkdir(parents=True, exist_ok=True)
    return lead, cwd


def test_nothing_runs_before_it_is_confirmed(orch: Orchestrator, project: str, repo: Path) -> None:
    (repo / "package.json").write_text('{"scripts": {"dev": "vite"}}')
    lead, _ = chat(orch, project)
    with pytest.raises(OrchestratorError, match="Confirm the project's run commands first"):
        orch.commands_to_run(lead)


def test_each_command_gets_its_folder_and_a_port_of_the_chat(
    orch: Orchestrator, folder: Path
) -> None:
    commands = [{**each, "port": None} for each in orch.project_commands("shop")["commands"]]
    orch.confirm_project_commands("shop", commands)
    lead, cwd = chat(orch, "shop")
    with pytest.raises(OrchestratorError, match="backend: there is no folder"):
        orch.commands_to_run(lead)
    for name in ("backend", "frontend"):
        (cwd / name).mkdir()

    run = orch.commands_to_run(lead)

    own = chat_ports.range_of(orch.store, lead)
    assert own is not None
    assert [(each["name"], each["cwd"]) for each in run] == [
        ("backend", str(cwd / "backend")),
        ("frontend", str(cwd / "frontend")),
    ]
    # The first port is the one the chat's agents start their servers on.
    assert [int(each["env"]["PORT"]) for each in run] == [own.last, own.last - 1]
    assert run[0]["env"]["ORCH_CHAT"] == lead and run[0]["env"]["ORCH_RUN"] == "backend"
    assert orch.commands_to_run(lead, "frontend") == run[1:]
    with pytest.raises(OrchestratorError, match="no run command docs"):
        orch.commands_to_run(lead, "docs")

    with listening(own.last):
        again = orch.commands_to_run(lead)
    # Another of the chat's, and not the one of the other command.
    assert int(again[0]["env"]["PORT"]) == own.last - 2


def test_no_two_commands_get_the_same_port(orch: Orchestrator, project: str) -> None:
    lead, _ = chat(orch, project)
    own = chat_ports.range_of(orch.store, lead)
    assert own is not None
    # The second asks for the port that would be the first's own.
    second = {**WEB, "name": "api", "port": own.last}
    orch.confirm_project_commands(project, [WEB, second])
    ports = [int(each["env"]["PORT"]) for each in orch.commands_to_run(lead)]
    assert ports == [own.last - 2, own.last]
    assert orch.commands_to_run(lead, "web")[0]["env"]["PORT"] == str(ports[0])


def test_two_chats_run_the_same_command_side_by_side(orch: Orchestrator, project: str) -> None:
    one, _ = chat(orch, project)
    two, _ = chat(orch, project)
    own = chat_ports.range_of(orch.store, one)
    assert own is not None
    wanted = own.first + 3  # a port no other test takes
    orch.confirm_project_commands(project, [{**WEB, "port": wanted}])

    assert orch.commands_to_run(one)[0]["env"]["PORT"] == str(wanted)
    with listening(wanted):
        other = orch.commands_to_run(two)[0]["env"]["PORT"]
    theirs = chat_ports.range_of(orch.store, two)
    assert theirs is not None and int(other) in theirs


LISTEN = """
import socket, sys, time
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(('127.0.0.1', int(sys.argv[1]))); s.listen(); print('up', flush=True); time.sleep(120)
"""


@pytest.fixture
def serve() -> Iterator[object]:
    started = []

    def start(env: dict[str, str]) -> None:
        proc = subprocess.Popen(
            [sys.executable, "-c", LISTEN, env["PORT"]],
            env={**os.environ, **env},
            stdout=subprocess.PIPE,
            text=True,
        )
        started.append(proc)
        assert proc.stdout is not None and proc.stdout.readline() == "up\n"

    yield start
    for proc in started:
        proc.kill()
        proc.wait()
        proc.stdout.close()


def test_a_server_says_which_command_started_it(orch: Orchestrator, project: str, serve) -> None:
    orch.confirm_project_commands(project, [{**WEB, "name": "web & api"}])
    lead, _ = chat(orch, project)
    serve(orch.commands_to_run(lead)[0]["env"])
    serve(orch.chat_environment(lead))  # one of a terminal

    orch.detect_servers()

    env = orch.chat_environment(lead)
    assert {each["run"]: each["started_by"] for each in orch.running_servers()} == {
        "web & api": "user",
        None: "user",
    }
    by_port = {each["port"]: each["run"] for each in orch.running_servers()}
    assert by_port[int(env["PORT"])] is None


# -- the API ---------------------------------------------------------------------------


def test_the_api_reads_confirms_and_says_what_to_start(orch: Orchestrator, project: str) -> None:
    client = TestClient(web.app, base_url="http://127.0.0.1")
    headers = {"Origin": "http://127.0.0.1", "Content-Type": "application/json"}
    path = f"/api/projects/{project}/run-commands"
    assert client.get(path).json()["confirmed"] is False
    assert client.get(path, headers={"sec-fetch-site": "cross-site"}).status_code == 403

    kept = client.post(path, json={"commands": [WEB]}, headers=headers).json()
    assert kept["commands"] == [WEB]

    lead, _ = chat(orch, project)
    start = f"/api/agents/{lead}/run-commands"
    ran = client.post(start, json={"name": "web"}, headers=headers).json()["commands"]
    assert ran[0]["command"] == "pnpm dev"
    refused = client.post(start, json={"name": 1}, headers=headers)
    assert (refused.status_code, refused.json()) == (400, {"error": "'name' must be a text"})
    assert client.post(path, json={}, headers=headers).status_code == 400


def test_the_apps_service_keeps_run_commands_only_with_the_owners_secret(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An agent's program could change what the app's next Run runs (#694)."""
    monkeypatch.setenv(owner.ENV, "s3cret")
    client = TestClient(web.app, base_url="http://127.0.0.1")
    headers = {"Origin": "http://127.0.0.1", "Content-Type": "application/json"}
    path = f"/api/projects/{project}/run-commands"
    for given in (headers, {**headers, owner.HEADER: "guess"}):
        refused = client.post(path, json={"commands": [WEB]}, headers=given)
        assert refused.status_code == 400
        assert refused.json()["error"].endswith("answer it in the app")
    assert client.get(path).json()["confirmed"] is False

    kept = client.post(path, json={"commands": [WEB]}, headers={**headers, owner.HEADER: "s3cret"})
    assert kept.json()["commands"] == [WEB]
