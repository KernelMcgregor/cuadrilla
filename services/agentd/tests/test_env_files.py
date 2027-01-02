"""The env files a new worktree gets (ADR 0044): the owner's, its own, or what the lead picks. With
real Git in temporary repositories; every value below is made up, and none may turn up anywhere but
in the files."""

from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from agentd import config, env_files, git, mcp_server, owner
from agentd.core import step_check, worktrees
from agentd.errors import OrchestratorError
from agentd.models import Agent, Run
from agentd.service import Orchestrator
from agentd.web import app as web

pytestmark = pytest.mark.usefixtures("team_chats", "owner_commits")

SECRET, MAIL, OTHER = "s3cr3t-of-mine", "m41l-k3y-of-mine", "n3w3r-of-mine"
IGNORE = ".env\n.env.local\n.env.worktree\n.fake-*\nnode_modules/\nsecrets/\n"
MINE = f"API_KEY={SECRET}\nPORT=3000\nDATABASE_URL=postgres://db.example.com/dev\n"


def run_git(root: Path, *args: str) -> str:
    return git.git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", *args)


def write(root: Path, files: dict[str, str]) -> None:
    for name, text in files.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text)


def commit(root: Path, files: dict[str, str]) -> None:
    write(root, files)
    run_git(root, "add", "-A")
    run_git(root, "commit", "-q", "-m", "change")


@pytest.fixture
def one(repo: Path, project: str) -> str:
    """A project that is one repository, with a package of its own env file."""
    commit(
        repo,
        {
            ".gitignore": IGNORE,
            ".env.example": "API_KEY=fill-me-in\nPORT=3000\n",
            "packages/mail/index.js": "",
        },
    )
    write(repo, {".env": MINE, "packages/mail/.env": f"MAIL_KEY={MAIL}\n"})
    return project


@pytest.fixture
def folder(tmp_path: Path, orch: Orchestrator) -> str:
    """A project of two repositories, the one calling the other."""
    backend, frontend = tmp_path / "shop" / "backend", tmp_path / "shop" / "frontend"
    for path in (backend, frontend):
        subprocess.run(["git", "init", "-q", "-b", "main", str(path)], check=True)
        commit(path, {".gitignore": IGNORE, ".env.example": "PORT=8000\n"})
    write(backend, {".env": f"API_KEY={SECRET}\nPORT=8000\nDB_PORT=5432\n"})
    write(frontend, {".env.local": "VITE_API_URL=http://localhost:8000/v1\nPORT=5173\n"})
    orch.set_automation_profile(dials={"plan_first": "no"})
    return orch.add_project(str(tmp_path / "shop"), "shop", "fake").name


def finish(orch: Orchestrator, run: Run) -> Run:
    assert orch.wait([run.agent_id], timeout=60)[0]
    done = orch.store.get_run(run.id)
    assert done
    return done


def worker(orch: Orchestrator, project: str) -> tuple[Agent, Agent, Run]:
    """A chat with a worker in a worktree: (lead, worker, its ended turn)."""
    lead = orch.start_chat(project, "hello", provider="fake")["chat"]["id"]
    assert orch.wait([lead], timeout=60)[0]
    agent, run = orch.spawn(project, "hello", parent_id=lead, sender=lead, worktree=True)
    return orch.agent(lead), agent, finish(orch, run)


def chat(orch: Orchestrator, project: str) -> tuple[Agent, Path, Run]:
    started = orch.start_chat(project, "hello", provider="fake")
    lead, run = orch.agent(started["chat"]["id"]), orch.store.get_run(started["run_id"])
    assert run
    return lead, Path(lead.cwd), finish(orch, run)


def settings(orch: Orchestrator, project: str, **body: Any) -> dict[str, Any]:
    return orch.set_project_env_files(project, {"repo": "", **body})["repos"][0]


def of_chat(orch: Orchestrator, project: str, lead: Agent) -> dict[str, dict[str, Any]]:
    return {each["repo"]: each for each in orch.chat_env_files(project, lead.id)["repos"]}


def variables(path: Path) -> dict[str, str]:
    return dict(line.split("=", 1) for line in path.read_text().splitlines())


def told(run: Run) -> str:
    context = json.loads((config.run_dir(run.id) / "ctx.json").read_text())
    return context["system_prompt"] + context["prompt"]


# -- finding them ----------------------------------------------------------------------


def test_what_is_found_in_a_repository(repo: Path, one: str) -> None:
    write(
        repo,
        {
            "node_modules/pkg/.env": "A=1",
            "secrets/key.json": "{}",
            ".env.worktree": "B=2",
            ".env.test": "tracked-not-ignored=1",
        },
    )
    found = env_files.find(repo, True)
    assert found.files == found.start == [".env", "packages/mail/.env"]
    assert found.starts == [".env.worktree", ".env.example"]  # the one for worktrees first


def test_a_worktreeinclude_is_the_starting_point(orch: Orchestrator, repo: Path, one: str) -> None:
    write(repo, {"secrets/key.json": "{}", "node_modules/a/b.json": "{}"})
    commit(repo, {".worktreeinclude": "# needed\n/.env\n*.json\n"})
    (view,) = orch.project_env_files(one)["repos"]
    assert {each["path"]: each["chosen"] for each in view["files"]} == {
        ".env": True,
        "packages/mail/.env": False,
        "secrets/key.json": True,
    }
    _, agent, _ = worker(orch, one)
    tree = Path(agent.cwd)
    assert (tree / ".env").exists() and not (tree / "packages/mail/.env").exists()
    # Its folder is no part of the repository: nothing is made there.
    assert not (tree / "secrets").exists()


def test_a_repository_without_any_has_nothing_to_choose(orch: Orchestrator, project: str) -> None:
    assert orch.project_env_files(project)["repos"] == []
    lead, _, run = worker(orch, project)
    assert orch.chat_env_files(project, lead.id) == {"repos": []}
    assert "Env files" not in told(run)


# -- the owner's -----------------------------------------------------------------------


def test_a_new_worktree_gets_the_owners_by_default(
    orch: Orchestrator, one: str, repo: Path
) -> None:
    lead, agent, run = worker(orch, one)
    tree = Path(agent.cwd)
    placed = variables(tree / ".env")
    assert placed["API_KEY"] == SECRET and 20000 <= int(placed["PORT"]) <= 31999
    assert variables(tree / "packages/mail/.env") == {"MAIL_KEY": MAIL}
    assert not (tree / ".env").is_symlink() and git.uncommitted(tree) == 0
    assert "`.env`, `packages/mail/.env`: copies of the user's" in told(run)

    # What an agent changes there never reaches the owner's, and stays as it is.
    (tree / ".env").write_text("API_KEY=an-agents\n")
    finish(orch, orch.send(agent.id, "more"))
    assert (tree / ".env").read_text() == "API_KEY=an-agents\n"
    assert (repo / ".env").read_text() == MINE
    view = of_chat(orch, one, lead)[""]
    assert view["edited"] == [".env"] and view["outdated"] == []


def test_the_files_go_before_the_setup_command(orch: Orchestrator, one: str) -> None:
    orch.confirm_project_setup(one, "", "cp .env .fake-seen")
    _, agent, _ = worker(orch, one)
    assert variables(Path(agent.cwd, ".fake-seen"))["API_KEY"] == SECRET


def test_only_the_files_that_are_chosen(orch: Orchestrator, one: str) -> None:
    view = settings(orch, one, files=["packages/mail/.env"])
    assert view["files"] == [
        {"path": ".env", "values": 3, "chosen": False},
        {"path": "packages/mail/.env", "values": 1, "chosen": True},
    ]
    _, agent, _ = worker(orch, one)
    assert not Path(agent.cwd, ".env").exists()
    assert Path(agent.cwd, "packages/mail/.env").exists()


def test_a_file_that_git_tracks_or_would_commit_is_refused(
    orch: Orchestrator, one: str, repo: Path
) -> None:
    lead, agent, _ = worker(orch, one)
    tree = Path(agent.cwd)
    (tree / ".env").unlink()
    (tree / "packages/mail/.env").unlink()
    write(tree, {".env": "TRACKED=1\n", ".gitignore": ".fake-*\n"})
    run_git(tree, "add", "-f", ".env", ".gitignore")
    run_git(tree, "commit", "-q", "-m", "track it")

    orch.set_chat_env_files(one, lead.id, "", "mine")
    assert (tree / ".env").read_text() == "TRACKED=1\n"
    assert not (tree / "packages/mail/.env").exists()
    why = "Git doesn't ignore it there"
    assert of_chat(orch, one, lead)[""]["left"] == {".env": why, "packages/mail/.env": why}


def test_nothing_is_written_through_a_link(orch: Orchestrator, one: str, tmp_path: Path) -> None:
    lead, agent, _ = worker(orch, one)
    tree, outside = Path(agent.cwd), tmp_path / "outside"
    outside.mkdir()
    (outside / "target").write_text("untouched")
    (tree / ".env").unlink()
    (tree / ".env").symlink_to(outside / "target")
    subprocess.run(["rm", "-r", str(tree / "packages/mail")], check=True)
    (tree / "packages/mail").symlink_to(outside)
    orch.set_chat_env_files(one, lead.id, "", "mine")
    assert (outside / "target").read_text() == "untouched"
    assert not (outside / ".env").exists()
    assert variables(tree / ".env")["API_KEY"] == SECRET and not (tree / ".env").is_symlink()


def test_a_later_change_is_offered_and_not_forced(orch: Orchestrator, one: str, repo: Path) -> None:
    lead, agent, _ = worker(orch, one)
    tree = Path(agent.cwd)
    write(repo, {".env": f"API_KEY={OTHER}\n", ".env.local": "NEW=1\n"})
    finish(orch, orch.send(agent.id, "more"))
    assert variables(tree / ".env")["API_KEY"] == SECRET
    assert of_chat(orch, one, lead)[""]["outdated"] == [".env", ".env.local"]

    (view,) = orch.set_chat_env_files(one, lead.id, "", "mine")["repos"]
    assert view["outdated"] == [] and view["by"] == "owner"
    assert variables(tree / ".env")["API_KEY"] == OTHER and (tree / ".env.local").exists()

    # One that you no longer have makes way too, so nothing of it is left unaccounted for.
    (repo / ".env.local").unlink()
    (view,) = orch.set_chat_env_files(one, lead.id, "", "mine")["repos"]
    assert view["files"] == [".env", "packages/mail/.env"]
    assert not (tree / ".env.local").exists()


def test_one_that_cannot_be_taken_away_stays_known(
    orch: Orchestrator, one: str, repo: Path
) -> None:
    lead, agent, _ = worker(orch, one)
    tree = Path(agent.cwd)
    write(tree, {".gitignore": ".fake-*\n"})  # Git would commit them now
    (view,) = orch.set_chat_env_files(one, lead.id, "", "own")["repos"]
    assert view["files"] == [".env", "packages/mail/.env"] and (tree / ".env").exists()
    log = tree / ".fake-log"
    log.write_text(f"key {SECRET} {MAIL}")
    step_check.env_files.clean(orch.store, agent, log)
    assert log.read_text() == "key [redacted] [redacted]"


def test_one_that_is_brought_back_gets_them_again(orch: Orchestrator, one: str) -> None:
    lead, agent, _ = worker(orch, one)
    tree, project = Path(agent.cwd), orch.project(one)
    (tree / ".fake-pids").unlink(missing_ok=True)
    with worktrees.lock():
        worktrees.remove(orch.store, project, agent)
    assert not tree.exists()
    worktrees.bring_back(orch.store, agent)  # before any turn: a conversation you take over
    assert variables(tree / ".env")["API_KEY"] == SECRET


# -- its own ---------------------------------------------------------------------------


def test_its_own_starts_from_another_file(orch: Orchestrator, one: str, repo: Path) -> None:
    commit(repo, {"packages/mail/.env.example": "MAIL_KEY=none\n"})
    assert settings(orch, one, mode="own")["start"] == ".env.example"
    lead, agent, run = worker(orch, one)
    tree = Path(agent.cwd)
    assert variables(tree / ".env")["API_KEY"] == "fill-me-in"
    assert variables(tree / "packages/mail/.env") == {"MAIL_KEY": "none"}
    assert "this chat's own" in told(run)
    view = of_chat(orch, one, lead)[""]
    assert (view["mode"], view["by"], view["own"]) == ("own", None, True)

    # A file of yours that Git ignores can be named too; a worktree that is there keeps its own.
    write(repo, {".env.worktree": "API_KEY=for-worktrees\n"})
    assert settings(orch, one, start=".env.worktree")["start"] == ".env.worktree"
    finish(orch, orch.send(agent.id, "more"))
    assert variables(tree / ".env")["API_KEY"] == "fill-me-in"
    _, other, _ = worker(orch, one)
    assert variables(Path(other.cwd, ".env"))["API_KEY"] == "for-worktrees"


@pytest.mark.parametrize(
    ("body", "why"),
    [
        ({"repo": "other"}, "has no repository other"),
        ({"mode": "all"}, "'mode' must be one of"),
        ({"files": "x"}, "'files' must be"),
        ({"files": ["../.env"]}, "'files' must be"),
        ({"files": [".gitignore"]}, "no file that Git ignores"),
        ({"start": "/etc/passwd"}, "Name a file in the repository"),
        ({"start": ".env"}, "your own env file"),
        ({"start": ".env.sample"}, "There is no file .env.sample"),
    ],
)
def test_a_choice_that_cannot_be_kept_says_why(
    orch: Orchestrator, one: str, body: dict[str, Any], why: str
) -> None:
    with pytest.raises(OrchestratorError, match=why):
        settings(orch, one, **body)
    assert env_files.chosen(orch.store, one) == {}


def test_two_chats_run_the_same_app_at_once(orch: Orchestrator, one: str, repo: Path) -> None:
    """An app that reads its port from .env alone, as many do."""
    app = (
        "import http.server\n"
        "env = dict(line.strip().split('=', 1) for line in open('.env'))\n"
        "http.server.HTTPServer(('127.0.0.1', int(env['PORT'])),"
        " http.server.SimpleHTTPRequestHandler).serve_forever()\n"
    )
    commit(repo, {"app.py": app})
    settings(orch, one, mode="own")
    trees = [Path(worker(orch, one)[1].cwd) for _ in range(2)]
    ports = [int(variables(tree / ".env")["PORT"]) for tree in trees]
    assert len(set(ports)) == 2
    env = {"PATH": os.environ["PATH"]}
    running = [subprocess.Popen([sys.executable, "app.py"], cwd=tree, env=env,
                                stderr=subprocess.DEVNULL) for tree in trees]  # fmt: skip
    try:
        for port in ports:
            for _ in range(100):
                with socket.socket() as probe:
                    if probe.connect_ex(("127.0.0.1", port)) == 0:
                        break
                time.sleep(0.05)
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/app.py", timeout=5) as page:
                assert page.status == 200
        assert all(each.poll() is None for each in running)
    finally:
        for each in running:
            each.kill()
            each.wait()


# -- ports -----------------------------------------------------------------------------


def test_a_chats_ports_replace_the_fixed_ones_and_their_addresses(
    orch: Orchestrator, folder: str
) -> None:
    lead, root, _ = chat(orch, folder)
    first = int(orch.chat_environment(lead.id)["PORT"])
    backend, frontend = variables(root / "backend/.env"), variables(root / "frontend/.env.local")
    assert backend == {"API_KEY": SECRET, "PORT": str(first), "DB_PORT": "5432"}
    assert frontend["VITE_API_URL"] == f"http://localhost:{first}/v1"
    assert frontend["PORT"] == str(first + 1)

    # A run command listens where the files say it does.
    commands = [
        {"repo": "backend", "name": "api", "command": "serve", "port": 8000},
        {"repo": "frontend", "name": "web", "command": "vite", "port": None},
    ]
    orch.confirm_project_commands(folder, commands)
    ports = {each["name"]: each["env"]["PORT"] for each in orch.commands_to_run(lead.id)}
    assert ports == {"api": str(first), "web": str(first + 1)}


def test_a_run_command_keeps_a_port_that_no_env_file_has(
    orch: Orchestrator, project: str, folder: str
) -> None:
    command = {"repo": "", "name": "web", "command": "vite", "port": 45173}
    orch.confirm_project_commands(project, [command])
    lead, _, _ = chat(orch, project)
    (web,) = orch.commands_to_run(lead.id)
    assert web["env"]["PORT"] == "45173"

    # Nor does one in a repository whose files name others, until an address leads to it.
    command = {"repo": "backend", "name": "docs", "command": "serve", "port": 45174}
    orch.confirm_project_commands(folder, [command])
    lead, root, _ = chat(orch, folder)
    assert orch.commands_to_run(lead.id)[0]["env"]["PORT"] == "45174"
    source = Path(orch.project(folder).path, "frontend/.env.local")
    source.write_text("DOCS_URL=http://localhost:45174\n")
    orch.set_chat_env_files(folder, lead.id, "frontend", "mine")
    moved = variables(root / "frontend/.env.local")["DOCS_URL"].rpartition(":")[2]
    assert moved != "45174" and orch.commands_to_run(lead.id)[0]["env"]["PORT"] == moved


def test_a_switch_keeps_the_ports_of_the_other_repositories(
    orch: Orchestrator, folder: str
) -> None:
    lead, root, _ = chat(orch, folder)
    before = variables(root / "frontend/.env.local")
    backend = Path(orch.project(folder).path, "backend/.env")
    backend.write_text("API_PORT=9100\nPORT=9000\nDOCS_PORT=1\nWEB_URL=http://localhost:5173\n")
    orch.set_chat_env_files(folder, lead.id, "backend", "mine")
    after = variables(root / "backend/.env")
    assert after["WEB_URL"].endswith(f":{before['PORT']}")
    taken = {before["PORT"], before["VITE_API_URL"].split(":")[2].split("/")[0]}
    assert not {after["PORT"], after["API_PORT"]} & taken


def test_how_a_line_is_changed() -> None:
    before = (
        b"PORT=3000\r\nexport API_PORT = '8000' # ours\nREDIS_PORT=6379\nSMTP_PORT=3000\n"
        b'URL="http://127.0.0.1:8000"\nFAR=https://example.com:8000\nLONG=localhost:80001\n'
    )
    after = (
        b"PORT=20000\r\nexport API_PORT = '20001' # ours\nREDIS_PORT=6379\nSMTP_PORT=3000\n"
        b'URL="http://127.0.0.1:20001"\nFAR=https://example.com:8000\nLONG=localhost:80001\n'
    )
    own = env_files.chat_ports.Range(20000, 20009)
    ports = env_files.own_ports([before], [], own)
    assert ports == {3000: 20000, 8000: 20001}
    assert env_files.moved(before, ports) == after


# -- what the lead picks ---------------------------------------------------------------


def call(monkeypatch: pytest.MonkeyPatch, lead: Agent, *args: str) -> dict[str, Any]:
    monkeypatch.setenv("ORCH_AGENT_ID", lead.id)
    return mcp_server.choose_env_file(*args)


def test_the_lead_picks_and_the_owner_can_switch(
    orch: Orchestrator, one: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead, agent, _ = worker(orch, one)
    with pytest.raises(OrchestratorError, match="'repo' must be one you pick for: none"):
        call(monkeypatch, lead, "own", "It migrates.")
    assert not orch.picks_env(lead.id)

    settings(orch, one, mode="lead")
    assert orch.picks_env(lead.id)
    run = finish(orch, orch.send(lead.id, "Add a column"))
    assert "with `choose_env_file`, before" in told(run)
    listed = call(monkeypatch, lead)
    assert listed == {
        "demo": {
            "picked": None,
            "mine": {
                ".env": ["API_KEY", "PORT", "DATABASE_URL"],
                "packages/mail/.env": ["MAIL_KEY"],
            },
            "own": {".env.example": ["API_KEY", "PORT"]},
        }
    }
    with pytest.raises(OrchestratorError, match="say why"):
        call(monkeypatch, lead, "own")
    with pytest.raises(OrchestratorError, match="'use' must be"):
        call(monkeypatch, lead, "both", "Why not")
    with pytest.raises(OrchestratorError, match="only a chat's lead"):
        call(monkeypatch, agent, "own", "It migrates.")

    why = "This task changes the database, so it shouldn't share yours."
    assert call(monkeypatch, lead, "own", f"{why} {SECRET}")["demo"]["picked"] == "own"
    tree = Path(agent.cwd)
    assert variables(tree / ".env")["API_KEY"] == "fill-me-in"
    assert not (tree / "packages/mail/.env").exists()  # the owner's makes way
    view = of_chat(orch, one, lead)[""]
    assert (view["mode"], view["by"], view["why"]) == ("own", "lead", f"{why} [redacted]")
    assert "choose_env_file" not in told(finish(orch, orch.send(lead.id, "Go on")))

    (view,) = orch.set_chat_env_files(one, lead.id, "", "mine")["repos"]
    assert (view["mode"], view["by"]) == ("mine", "owner")
    assert variables(tree / ".env")["API_KEY"] == SECRET
    with pytest.raises(OrchestratorError, match="the user picked"):
        call(monkeypatch, lead, "own", "It migrates.")
    # The chat's next worktree gets what was picked.
    other, run = orch.spawn(one, "hello", parent_id=lead.id, worktree=True)
    finish(orch, run)
    assert other.cwd != agent.cwd and variables(Path(other.cwd, ".env"))["API_KEY"] == SECRET


def test_what_the_owner_confirms_is_theirs(
    orch: Orchestrator, one: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings(orch, one, mode="lead")
    lead, _, _ = worker(orch, one)
    orch.set_chat_env_files(one, lead.id, "", "mine")  # what it has until the lead picks
    with pytest.raises(OrchestratorError, match="the user picked"):
        call(monkeypatch, lead, "own", "It migrates.")
    other, _, _ = worker(orch, one)
    call(monkeypatch, other, "own", "It migrates.")
    orch.set_chat_env_files(one, other.id, "", "own")
    with pytest.raises(OrchestratorError, match="the user picked"):
        call(monkeypatch, other, "mine", "It needs the real one.")


def test_a_pick_of_what_is_there_keeps_what_was_written_in_it(
    orch: Orchestrator, one: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings(orch, one, mode="lead")
    lead, agent, _ = worker(orch, one)
    env = Path(agent.cwd, ".env")
    env.write_text(env.read_text() + "ADDED=by-the-setup\n")
    call(monkeypatch, lead, "mine", "Nothing shared changes.")
    assert variables(env)["ADDED"] == "by-the-setup"
    assert of_chat(orch, one, lead)[""]["by"] == "lead"


def test_a_lead_under_the_chats_lead_does_not_pick(
    orch: Orchestrator, one: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings(orch, one, mode="lead")
    lead, _, _ = worker(orch, one)
    under, run = orch.spawn(one, "hello", parent_id=lead.id, worktree=True, role="lead")
    assert "choose_env_file" not in told(finish(orch, run))
    assert orch.picks_env(lead.id) and not orch.picks_env(under.id)
    with pytest.raises(OrchestratorError, match="only a chat's lead"):
        call(monkeypatch, under, "own", "It migrates.")


def test_without_a_file_to_start_from_there_is_no_own(
    orch: Orchestrator, one: str, repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    run_git(repo, "rm", "-q", ".env.example")
    run_git(repo, "commit", "-q", "-m", "gone")
    settings(orch, one, mode="lead")
    lead, agent, _ = worker(orch, one)
    with pytest.raises(OrchestratorError, match="no file for its own to start from"):
        call(monkeypatch, lead, "own", "It migrates.")
    assert env_files.picks(orch.store, lead.id) == {}
    assert of_chat(orch, one, lead)[""]["own"] is False


def test_a_pick_is_for_its_repository(
    orch: Orchestrator, folder: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    for repo in ("backend", "frontend"):
        orch.set_project_env_files(folder, {"repo": repo, "mode": "lead"})
    lead, root, run = chat(orch, folder)
    assert "the env file of `backend`, `frontend`" in told(run)
    with pytest.raises(OrchestratorError, match="'repo' must be one you pick for"):
        call(monkeypatch, lead, "own", "It migrates.")
    call(monkeypatch, lead, "own", "It migrates.", "backend")
    views = of_chat(orch, folder, lead)
    assert (views["backend"]["mode"], views["frontend"]["mode"]) == ("own", "mine")
    assert "API_KEY" not in variables(root / "backend/.env")
    assert (root / "frontend/.env.local").exists()


# -- a folder without Git --------------------------------------------------------------


def test_a_copy_of_a_folder_is_treated_alike(orch: Orchestrator, tmp_path: Path) -> None:
    notes = tmp_path / "notes"
    write(notes, {"a.txt": "a\n", ".env": MINE, ".env.example": "API_KEY=none\n"})
    write(notes, {".env.dist": "A=1\n", ".env.local.example": "B=1\n"})
    orch.add_project(str(notes), "notes", "fake")
    orch.set_automation_profile(dials={"plan_first": "no"})
    lead, root, run = chat(orch, "notes")
    assert variables(root / ".env")["API_KEY"] == SECRET
    assert "copies of the user's" in told(run) and "to be read in the folder" not in told(run)

    # Those to start from are files as any other.
    assert (root / ".env.dist").exists()
    write(root, {".env": "API_KEY=an-agents\n", "a.txt": "b\n", ".env.local.example": "B=2\n"})
    finish(orch, orch.send(lead.id, "more"))
    applied = orch.apply_chat("notes", lead.id)["applied"]
    assert "a.txt" in applied and ".env.local.example" in applied and ".env" not in applied
    assert (notes / ".env").read_text() == MINE  # never the folder's own

    orch.set_chat_env_files("notes", lead.id, "", "own")
    assert variables(root / ".env") == {"API_KEY": "none"}


# -- the values ------------------------------------------------------------------------


def holders(root: Path, *values: str) -> list[str]:
    """The files below `root` that hold one of the values."""
    found = []
    for path in root.rglob("*"):
        if path.is_file() and not path.is_symlink():
            data = path.read_bytes()
            found += [str(path.relative_to(root)) for value in values if value.encode() in data]
    return found


def test_no_value_reaches_a_prompt_a_log_the_state_or_the_database(
    orch: Orchestrator, one: str, repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings(orch, one, mode="lead")
    # A setup that prints them, as one with a debug flag does, and fails.
    orch.confirm_project_setup(one, "", "cat .env packages/mail/.env; exit 3")
    lead, agent, run = worker(orch, one)
    assert run.status == "failed" and run.error and "API_KEY=[redacted]" in run.error
    assert orch.wait([lead.id], timeout=60)[0]
    call(monkeypatch, lead)
    call(monkeypatch, lead, "mine", f"It needs {MAIL}")
    output = orch.chat_setup_output(one, lead.id)["text"]
    assert "API_KEY=[redacted]" in output and "MAIL_KEY=[redacted]" in output

    client = TestClient(web.app, base_url="http://127.0.0.1")
    texts = [client.get(path).text for path in (
        "/api/state", f"/api/projects/{one}/env-files", f"/api/projects/{one}/setup",
        f"/api/projects/{one}/chats/{lead.id}/env-files",
        f"/api/projects/{one}/chats/{lead.id}/setup",
        f"/api/projects/{one}/chats/{lead.id}/record",
    )]  # fmt: skip
    assert all(SECRET not in text and MAIL not in text for text in texts)

    with orch.store.connection() as conn:
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    # Everything cuadrilla keeps (prompts, logs, database), but for the worktrees' own files.
    found = holders(config.home(), SECRET, MAIL)
    tree = Path(agent.cwd).relative_to(config.home())
    assert sorted(found) == [f"{tree}/.env", f"{tree}/packages/mail/.env"]
    assert holders(repo / ".git", SECRET, MAIL) == []


def test_what_checks_and_dev_servers_print_is_cleaned(orch: Orchestrator, one: str) -> None:
    _, agent, _ = worker(orch, one)
    log = config.logs_dir() / "check.log"
    wanted = [("cat .env; exit 1", agent.cwd)]
    assert step_check._run_all(orch.store, agent, wanted, iter([log]))
    assert "API_KEY=[redacted]" in log.read_text() and SECRET not in log.read_text()

    server = {"name": "web", "runtimeExecutable": "sh", "runtimeArgs": ["-c", "cat .env; sleep 60"]}
    write(
        Path(agent.cwd),
        {".claude/launch.json": json.dumps({"version": "0.0.1", "configurations": [server]})},
    )
    orch.dev_server_start(agent.id)
    log = config.logs_dir() / f"devserver-{agent.id}-web.log"
    for _ in range(100):
        if SECRET in log.read_text():
            break
        time.sleep(0.05)
    orch.dev_server_stop(agent.id)
    assert "API_KEY=[redacted]" in log.read_text() and SECRET not in log.read_text()


def test_hiding_leaves_ordinary_words(tmp_path: Path) -> None:
    env = tmp_path / ".env"
    env.write_text(
        "MODE=development\nA=short\nB='quoted-value' # note\n"
        'KEY="line-one-of-it\nline-two-of-it"\nC=plain-value # a note\n'
    )
    text = "development short quoted-value line-two-of-it plain-value a note"
    assert env_files.hide(text, [env]) == (
        "development short [redacted] [redacted] [redacted] a note"
    )
    assert env_files.names(env) == ["MODE", "A", "B", "KEY", "C"]


# -- over HTTP, and what goes ----------------------------------------------------------


def test_the_api(orch: Orchestrator, one: str, monkeypatch: pytest.MonkeyPatch) -> None:
    headers = {"Origin": "http://127.0.0.1", "Content-Type": "application/json"}
    client = TestClient(web.app, base_url="http://127.0.0.1", headers=headers)
    path = f"/api/projects/{one}/env-files"
    assert client.get(path).json()["repos"][0]["mode"] == "mine"
    assert client.post(path, json={"mode": "own"}).status_code == 400
    assert client.post(path, json={"repo": "", "mode": "own"}).json()["repos"][0]["mode"] == "own"
    lead, _, _ = worker(orch, one)
    chats = f"/api/projects/{one}/chats/{lead.id}/env-files"
    assert client.get(chats).json()["repos"][0]["files"] == [".env"]
    assert client.post(chats, json={"repo": "", "mode": "lead"}).status_code == 400
    switched = client.post(chats, json={"repo": "", "mode": "mine"}).json()["repos"][0]
    assert (switched["mode"], switched["by"]) == ("mine", "owner")
    # An agent that calls the service must not give itself the owner's.
    monkeypatch.setattr(owner, "confirmed", lambda proof: False)
    for at, body in ((path, {"repo": "", "mode": "mine"}), (chats, {"repo": "", "mode": "mine"})):
        refused = client.post(at, json=body)
        assert refused.status_code == 400 and "only the owner" in refused.json()["error"]


def test_the_choices_go_with_the_project_and_the_chat(orch: Orchestrator, one: str) -> None:
    settings(orch, one, mode="own")
    lead, agent, _ = worker(orch, one)
    orch.set_chat_env_files(one, lead.id, "", "mine")
    assert env_files.picks(orch.store, lead.id)
    assert orch.wait([lead.id], timeout=60)[0]
    orch.store.delete_agent(agent.id)
    orch.store.delete_agent(lead.id)
    orch.store.delete_project(one)
    assert env_files.picks(orch.store, lead.id) == {} == env_files.chosen(orch.store, one)
