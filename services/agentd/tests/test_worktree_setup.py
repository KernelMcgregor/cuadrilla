"""Setting up each new worktree (ADR 0043): the command found in a repository's lockfiles, kept
once the owner confirmed it, and run before the first turn that may write files there. With real
Git in temporary repositories."""

from __future__ import annotations

import json
import subprocess
import threading
import time
from collections.abc import Callable
from pathlib import Path

import pytest
from starlette.testclient import TestClient

from agentd import config, git, owner, worktree_setup
from agentd.core import worktree_setup as running
from agentd.core import worktrees
from agentd.errors import OrchestratorError
from agentd.models import Agent, Run
from agentd.service import Orchestrator
from agentd.web import app as web

pytestmark = pytest.mark.usefixtures("team_chats", "owner_commits")

COUNT = "echo run >> .fake-setup"  # a line for each time it ran


def run_git(root: Path, *args: str) -> str:
    who = ("-c", "user.name=t", "-c", "user.email=t@example.com")
    return git.git(root, *who, *args)


def commit(root: Path, **files: str) -> None:
    for name, text in files.items():
        (root / name.replace("__", ".")).write_text(text)
    run_git(root, "add", "-A")
    run_git(root, "commit", "-q", "-m", "change")


def new_repo(path: Path) -> Path:
    subprocess.run(["git", "init", "-q", "-b", "main", str(path)], check=True)
    commit(path, uv__lock="one\n", __gitignore=".fake-*\n")
    return path


@pytest.fixture
def one(orch: Orchestrator, repo: Path, project: str) -> str:
    """A project that is one repository."""
    commit(repo, uv__lock="one\n", __gitignore=".fake-*\n")
    return project


@pytest.fixture
def folder(tmp_path: Path, orch: Orchestrator) -> str:
    """A project of two repositories."""
    for name in ("backend", "frontend"):
        new_repo(tmp_path / "shop" / name)
    orch.set_automation_profile(dials={"plan_first": "no"})  # a planning turn sets nothing up
    return orch.add_project(str(tmp_path / "shop"), "shop", "fake").name


def finish(orch: Orchestrator, run: Run) -> Run:
    assert orch.wait([run.agent_id], timeout=60)[0]
    done = orch.store.get_run(run.id)
    assert done
    return done


def worker(orch: Orchestrator, project: str, prompt: str = "hello") -> tuple[Agent, Agent, Run]:
    """A chat with a worker in the worktree that it made: (lead, worker, its ended turn)."""
    lead = orch.start_chat(project, "hello", provider="fake")["chat"]["id"]
    assert orch.wait([lead], timeout=60)[0]
    agent, run = orch.spawn(project, prompt, parent_id=lead, sender=lead, worktree=True)
    return orch.agent(lead), agent, finish(orch, run)


def chat(orch: Orchestrator, project: str) -> tuple[Agent, Path, Run]:
    """A chat in a folder of several repositories: its lead works in the workspace."""
    started = orch.start_chat(project, "hello", provider="fake")
    lead = orch.agent(started["chat"]["id"])
    run = orch.store.get_run(started["run_id"])
    assert run
    return lead, Path(lead.cwd), finish(orch, run)


def ran(tree: Path) -> int:
    log = tree / ".fake-setup"
    return len(log.read_text().splitlines()) if log.exists() else 0


def prompt_of(run: Run) -> str:
    return json.loads((config.run_dir(run.id) / "ctx.json").read_text())["prompt"]


def states(orch: Orchestrator, project: str, lead: Agent) -> dict[str, str]:
    return {each["name"]: each["state"] for each in orch.chat_setup(project, lead.id)["repos"]}


def until(check: Callable[[], bool]) -> None:
    """Wait for what follows a turn's end."""
    for _ in range(200):
        if check():
            return
        time.sleep(0.05)
    raise AssertionError("it never came")


# -- finding the command ---------------------------------------------------------------


@pytest.mark.parametrize(
    ("files", "command", "found_in"),
    [
        ({}, "", []),
        ({"uv.lock": ""}, "uv sync", ["uv.lock"]),
        ({"pnpm-lock.yaml": ""}, "pnpm install --frozen-lockfile", ["pnpm-lock.yaml"]),
        ({"package-lock.json": "", "package.json": "{}"}, "npm ci", ["package-lock.json"]),
        ({"yarn.lock": ""}, "yarn install --frozen-lockfile", ["yarn.lock"]),
        ({"yarn.lock": "", ".yarnrc.yml": ""}, "yarn install --immutable", ["yarn.lock"]),
        (
            {"yarn.lock": "", "package.json": '{"packageManager": "yarn@4.1.0"}'},
            "yarn install --immutable",
            ["yarn.lock"],
        ),
        # Two lockfiles of one kind: one of them is left over.
        (
            {"pnpm-lock.yaml": "", "package-lock.json": ""},
            "pnpm install --frozen-lockfile",
            ["pnpm-lock.yaml"],
        ),
        (
            {"package-lock.json": "", "poetry.lock": ""},
            "npm ci && poetry install",
            ["package-lock.json", "poetry.lock"],
        ),
        # A part with a lockfile of its own, and the tests' own data.
        (
            {"pnpm-lock.yaml": "", "services/api/uv.lock": "", "tests/app/yarn.lock": ""},
            "pnpm install --frozen-lockfile && (cd services/api && uv sync)",
            ["pnpm-lock.yaml", "services/api/uv.lock"],
        ),
        # Without a lockfile.
        ({"package.json": '{"scripts": {"dev": "x"}}'}, "", []),
        ({"package.json": '{"devDependencies": {"a": "1"}}'}, "npm install", ["package.json"]),
        ({"package.json": "{not json"}, "", []),
        ({"pyproject.toml": "[tool.uv]\n"}, "uv sync", ["pyproject.toml"]),
        ({"pyproject.toml": "not toml ["}, "", []),
        ({"requirements.txt": "a"}, "", []),  # its environment would be committed
        (
            {"requirements.txt": "a", ".gitignore": ".venv\n"},
            "python3 -m venv .venv && .venv/bin/python -m pip install -r requirements.txt",
            ["requirements.txt"],
        ),
    ],
)
def test_a_repository_says_how_it_is_set_up(
    repo: Path, files: dict[str, str], command: str, found_in: list[str]
) -> None:
    for name, text in files.items():
        (repo / name).parent.mkdir(parents=True, exist_ok=True)
        (repo / name).write_text(text)
    run_git(repo, "add", "-A")
    assert worktree_setup.detect(repo) == (command, found_in)


def test_a_file_git_does_not_have_says_nothing(repo: Path) -> None:
    (repo / "uv.lock").write_text("")
    assert worktree_setup.detect(repo) == ("", [])


# -- confirming it ---------------------------------------------------------------------


def test_what_is_confirmed_stays_when_the_repository_changes(
    orch: Orchestrator, one: str, repo: Path
) -> None:
    found = orch.project_setup(one)["repos"]
    assert found == [
        {
            "repo": "",
            "name": "demo",
            "command": "uv sync",
            "confirmed": False,
            "found": "uv sync",
            "found_in": ["uv.lock"],
        }
    ]
    orch.confirm_project_setup(one, "", " uv sync --all-extras ")
    run_git(repo, "mv", "uv.lock", "poetry.lock")
    (after,) = orch.project_setup(one)["repos"]
    assert (after["command"], after["confirmed"]) == ("uv sync --all-extras", True)
    assert after["found"] == "poetry install"

    (none,) = orch.confirm_project_setup(one, "", "")["repos"]
    assert (none["command"], none["confirmed"]) == ("", True)
    (again,) = orch.confirm_project_setup(one, "", None)["repos"]
    assert (again["command"], again["confirmed"]) == ("poetry install", False)


@pytest.mark.parametrize(
    ("repo_name", "command", "why"),
    [
        ("other", "uv sync", "has no repository other"),
        ("", 1, "must be a text"),
        ("", "a\nb", "on one line"),
        ("", "a" * 1001, "1000 characters at most"),
    ],
)
def test_a_command_that_cannot_be_kept_says_why(
    orch: Orchestrator, one: str, repo_name: str, command: object, why: str
) -> None:
    with pytest.raises(OrchestratorError, match=why):
        orch.confirm_project_setup(one, repo_name, command)
    assert not orch.project_setup(one)["repos"][0]["confirmed"]


def test_it_goes_with_the_project(orch: Orchestrator, one: str) -> None:
    orch.confirm_project_setup(one, "", COUNT)
    orch.store.delete_project(one)
    assert worktree_setup.confirmed(orch.store, one) == {}


def test_a_folder_without_git_has_nothing_to_set_up(orch: Orchestrator, tmp_path: Path) -> None:
    (tmp_path / "notes").mkdir()
    orch.add_project(str(tmp_path / "notes"), "notes", "fake")
    assert orch.project_setup("notes")["repos"] == []


def test_agents_are_told_that_it_is_done_for_them(orch: Orchestrator, folder: str) -> None:
    project = orch.project(folder)
    assert worktree_setup.brief(orch.store, project) == ""
    orch.confirm_project_setup(folder, "backend", "uv sync")
    orch.confirm_project_setup(folder, "frontend", "")
    told = worktree_setup.brief(orch.store, project)
    assert "with `uv sync` in `backend`, and again" in told and "frontend" not in told


# -- running it ------------------------------------------------------------------------


def test_a_command_nobody_confirmed_does_not_run(
    orch: Orchestrator, one: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(worktree_setup, "LOCKFILES", (("uv.lock", "python", lambda at: COUNT),))
    assert orch.project_setup(one)["repos"][0]["command"] == COUNT
    lead, agent, run = worker(orch, one)
    assert run.status == "done" and ran(Path(agent.cwd)) == 0
    assert orch.chat_setup(one, lead.id) == {"run": None, "repos": []}


def test_a_new_worktree_is_set_up_once_before_its_first_turn(
    orch: Orchestrator, one: str, repo: Path
) -> None:
    orch.confirm_project_setup(one, "", f"{COUNT}; echo $PORT $ORCH_CHAT > .fake-env")
    lead, agent, run = worker(orch, one)
    tree = Path(agent.cwd)

    assert run.status == "done" and ran(tree) == 1
    assert ran(repo) == 0  # never in the owner's checkout, where the lead's turn was
    port, chat_id = (tree / ".fake-env").read_text().split()
    assert chat_id == lead.id and 20000 <= int(port) <= 31999
    view = orch.chat_setup(one, lead.id)
    assert view["run"] == run.id
    assert view["repos"][0]["state"] == "ready" and view["repos"][0]["agent_id"] == agent.id

    assert finish(orch, orch.send(agent.id, "more")).status == "done"
    assert ran(tree) == 1


def test_a_project_that_is_itself_a_worktree_is_left_alone(
    orch: Orchestrator, one: str, repo: Path, tmp_path: Path
) -> None:
    mine = tmp_path / "mine"
    run_git(repo, "worktree", "add", "-q", "-b", "mine", str(mine))
    orch.add_project(str(mine), "mine", "fake")
    orch.confirm_project_setup("mine", "", COUNT)
    started = orch.start_chat("mine", "hello", provider="fake")
    assert orch.wait([started["chat"]["id"]], timeout=60)[0]
    lead = orch.agent(started["chat"]["id"])
    assert Path(lead.cwd) == mine and ran(mine) == 0


def test_one_that_is_brought_back_is_set_up_again(orch: Orchestrator, one: str) -> None:
    orch.confirm_project_setup(one, "", COUNT)
    _, agent, _ = worker(orch, one)
    tree, project = Path(agent.cwd), orch.project(one)
    (tree / ".fake-pids").unlink(missing_ok=True)
    with worktrees.lock():
        worktrees.remove(orch.store, project, agent)
    assert not tree.exists()

    assert finish(orch, orch.send(agent.id, "more")).status == "done"
    assert ran(tree) == 1  # a new checkout: its file is new too


def test_each_repository_of_a_chat_is_set_up_with_its_own(
    orch: Orchestrator, folder: str, tmp_path: Path
) -> None:
    orch.confirm_project_setup(folder, "backend", COUNT)
    orch.confirm_project_setup(folder, "frontend", f"{COUNT}; {COUNT}")
    lead, root, run = chat(orch, folder)
    assert run.status == "done"
    assert (ran(root / "backend"), ran(root / "frontend")) == (1, 2)
    assert states(orch, folder, lead) == {"backend": "ready", "frontend": "ready"}

    # One cloned into the folder later gets its worktree, and its setup, with the next turn.
    new_repo(tmp_path / "shop" / "docs")
    orch.confirm_project_setup(folder, "docs", COUNT)
    finish(orch, orch.send(lead.id, "more"))
    assert (ran(root / "docs"), ran(root / "backend")) == (1, 1)


def test_it_runs_again_when_a_merge_brought_in_another_lockfile(
    orch: Orchestrator, one: str, repo: Path
) -> None:
    orch.confirm_project_setup(one, "", COUNT)
    _, agent, _ = worker(orch, one)
    tree = Path(agent.cwd)

    commit(repo, code__txt="x\n")
    run_git(tree, "merge", "-q", "main")
    finish(orch, orch.send(agent.id, "more"))
    assert ran(tree) == 1  # the lockfile is the same

    (tree / "uv.lock").write_text("an agent adds a package\n")
    finish(orch, orch.send(agent.id, "more"))
    assert ran(tree) == 1  # and installed it itself
    run_git(tree, "checkout", "-q", "uv.lock")

    commit(repo, uv__lock="two\n")
    run_git(tree, "merge", "-q", "main")
    finish(orch, orch.send(agent.id, "more"))
    assert ran(tree) == 2


def test_a_turn_that_only_plans_sets_nothing_up(orch: Orchestrator, folder: str) -> None:
    orch.confirm_project_setup(folder, "backend", COUNT)
    lead, root, run = chat(orch, folder)
    (root / "backend" / ".fake-setup").unlink()
    (git.git_dir(root / "backend") / running.MARK).unlink()
    project, trees = orch.project(folder), running.repo_trees.read(orch.store, lead)
    orch.store.set_plan_state(lead.id, "planning")
    assert running.before_turn(orch.store, run, orch.agent(lead.id), project, trees) == ""
    assert ran(root / "backend") == 0
    orch.store.set_plan_state(lead.id, None)
    running.before_turn(orch.store, run, orch.agent(lead.id), project, trees)
    assert ran(root / "backend") == 1


def test_agents_that_share_a_worktree_set_it_up_once(orch: Orchestrator, folder: str) -> None:
    lead, root, run = chat(orch, folder)
    orch.confirm_project_setup(folder, "backend", f"sleep 0.5; {COUNT}")
    project, trees = orch.project(folder), running.repo_trees.read(orch.store, lead)
    both = [
        threading.Thread(target=running.before_turn, args=(orch.store, run, lead, project, trees))
        for _ in range(2)
    ]
    for each in both:
        each.start()
    for each in both:
        each.join()
    assert ran(root / "backend") == 1


def test_nothing_of_the_services_own_reaches_the_command(
    orch: Orchestrator, folder: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead, root, run = chat(orch, folder)
    orch.confirm_project_setup(folder, "backend", "env > .fake-env")
    for name in (owner.ENV, running.preview.SECRET_ENV, "VIRTUAL_ENV"):
        monkeypatch.setenv(name, "kept-apart")
    trees = running.repo_trees.read(orch.store, lead)
    running.before_turn(orch.store, run, lead, orch.project(folder), trees)
    assert "kept-apart" not in (root / "backend" / ".fake-env").read_text()


# -- when it fails ---------------------------------------------------------------------

FAILS = (
    "printf '\\033[31mone\\033[0m\\n'; echo run >> .fake-setup; echo 'no such package' >&2; exit 3"
)


def test_a_lead_is_told_and_the_chat_waits(orch: Orchestrator, folder: str) -> None:
    orch.confirm_project_setup(folder, "backend", COUNT)
    orch.confirm_project_setup(folder, "frontend", FAILS)
    lead, root, run = chat(orch, folder)

    assert run.status == "done"
    told = prompt_of(run)
    assert "`frontend`: " in told and "exit 3" in told and "one\nno such package" in told
    assert "request_decision" in told and "`backend`" not in told
    shown = {each["name"]: each for each in orch.chat_setup(folder, lead.id)["repos"]}
    assert shown["backend"]["state"] == "ready"
    assert shown["frontend"]["state"] == "failed" and shown["frontend"]["why"] == "exit 3"
    assert shown["frontend"]["tail"] == "one\nno such package"
    assert orch.chat_setup_output(folder, lead.id, "frontend")["text"].startswith("one\n")
    (view,) = orch.chat_list(folder)
    assert (view["state"], view["setup_failed"]) == ("waiting", ["frontend"])

    # A teammate's message is no answer of the owner's.
    mate = orch.create_agent(folder, parent_id=lead.id)
    finish(orch, orch.send(lead.id, "Which port?", sender=mate.id))
    until(lambda: orch.chat_list(folder)[0]["state"] == "waiting")
    assert orch.chat_list(folder)[0]["setup_failed"] == ["frontend"]

    # It isn't run again with each message, but stays told, without asking once more.
    again = finish(orch, orch.send(lead.id, "And now?"))
    assert ran(root / "frontend") == 1 and "exit 3" in prompt_of(again)
    assert "request_decision" not in prompt_of(again)
    until(lambda: orch.chat_list(folder)[0]["state"] == "in_review")
    assert orch.chat_list(folder)[0]["setup_failed"] == []


def test_a_worker_does_not_start_and_its_lead_hears_why(orch: Orchestrator, one: str) -> None:
    orch.confirm_project_setup(one, "", FAILS)
    lead, agent, run = worker(orch, one)
    assert run.status == "failed"
    assert run.error and "no such package" in run.error and "request_decision" in run.error
    assert not (config.run_dir(run.id) / "ctx.json").exists()
    until(lambda: len(orch.store.runs_of(lead.id)) == 2)
    assert orch.wait([lead.id], timeout=60)[0]
    assert "could not be set up" in orch.store.runs_of(lead.id)[-1].prompt
    until(lambda: orch.chat_list(one)[0]["state"] == "waiting")
    assert orch.chat_list(one)[0]["setup_failed"] == ["demo"]

    # Its lead may have put it right: another message to it tries again.
    orch.confirm_project_setup(one, "", FAILS.replace("exit 3", "test -e .fake-fixed"))
    assert finish(orch, orch.send(agent.id, "more")).status == "failed"
    (Path(agent.cwd) / ".fake-fixed").touch()
    assert finish(orch, orch.send(agent.id, "more")).status == "done"
    assert states(orch, one, lead) == {"demo": "ready"}


def test_one_that_takes_too_long_is_ended(
    orch: Orchestrator, folder: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead, root, run = chat(orch, folder)
    monkeypatch.setattr(running, "SETUP_SECONDS", 0.5)
    orch.confirm_project_setup(
        folder, "backend", "echo waiting; (sleep 2; touch .fake-late) & wait"
    )
    trees = running.repo_trees.read(orch.store, lead)
    began = time.monotonic()
    told = running.before_turn(orch.store, run, lead, orch.project(folder), trees)
    assert time.monotonic() - began < 2
    assert "took over" in told and "waiting" in told
    time.sleep(2)
    assert not (root / "backend" / ".fake-late").exists()


def test_a_stopped_turn_ends_its_setup_and_the_next_starts_over(
    orch: Orchestrator, folder: str
) -> None:
    lead, root, _ = chat(orch, folder)
    orch.confirm_project_setup(folder, "backend", f"{COUNT}; test -e .fake-go || sleep 60")
    run = orch.send(lead.id, "more")
    for _ in range(300):
        if ran(root / "backend"):
            break
        time.sleep(0.05)
    assert states(orch, folder, lead) == {"backend": "running"}
    orch.stop(lead.id)
    assert finish(orch, run).status == "stopped"
    assert states(orch, folder, lead) == {"backend": "stopped"}

    (root / "backend" / ".fake-go").touch()
    assert finish(orch, orch.send(lead.id, "more")).status == "done"
    assert states(orch, folder, lead) == {"backend": "ready"}


def test_a_runner_that_died_leaves_no_setup_running(orch: Orchestrator, folder: str) -> None:
    orch.confirm_project_setup(folder, "backend", COUNT)
    lead, _, _ = chat(orch, folder)
    (setup,) = worktree_setup.of_chat(orch.store, lead.id)
    assert worktree_setup.move(orch.store, setup, "running")
    assert states(orch, folder, lead) == {"backend": "stopped"}


def test_the_owner_has_it_tried_again(orch: Orchestrator, folder: str) -> None:
    orch.confirm_project_setup(folder, "frontend", "test -e .fake-fixed")
    lead, root, _ = chat(orch, folder)
    (root / "frontend" / ".fake-fixed").touch()

    orch.answer_chat_setup(folder, lead.id, "retry")
    assert orch.wait([lead.id], timeout=60)[0]
    last = orch.store.runs_of(lead.id)[-1]
    assert last.prompt == "Set up frontend again, then go on."
    assert "The setup of `frontend` works now" in prompt_of(last)
    assert states(orch, folder, lead) == {"frontend": "ready"}
    with pytest.raises(OrchestratorError, match="no setup of this chat failed"):
        orch.answer_chat_setup(folder, lead.id, "retry")


def test_the_owner_skips_it_for_the_chats_other_worktrees_too(
    orch: Orchestrator, one: str, repo: Path
) -> None:
    orch.confirm_project_setup(one, "", FAILS)
    lead, agent, _ = worker(orch, one)
    assert orch.wait([lead.id], timeout=60)[0]
    orch.answer_chat_setup(one, lead.id, "skip")
    assert orch.wait([lead.id], timeout=60)[0]
    said = orch.store.runs_of(lead.id)[-1].prompt
    assert said == f"Go on without setting up demo. Start {agent.name} again."

    assert finish(orch, orch.send(agent.id, "more")).status == "done"
    other, run = orch.spawn(one, "hello", parent_id=lead.id, worktree=True)
    assert other.cwd != agent.cwd and finish(orch, run).status == "done"
    assert (ran(Path(agent.cwd)), ran(Path(other.cwd))) == (1, 0)
    assert states(orch, one, lead) == {"demo": "skipped"}

    # Not once what it would do has changed.
    commit(Path(other.cwd), uv__lock="two\n")
    assert finish(orch, orch.send(other.id, "more")).status == "failed"


def test_an_answer_that_cannot_be_sent_changes_nothing(
    orch: Orchestrator, folder: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    orch.confirm_project_setup(folder, "frontend", "false")
    lead, _, _ = chat(orch, folder)

    def refuse(self: Orchestrator, agent_id: str, message: str) -> Run:
        raise OrchestratorError("no")

    monkeypatch.setattr(Orchestrator, "send", refuse)
    with pytest.raises(OrchestratorError, match="no"):
        orch.answer_chat_setup(folder, lead.id, "skip")
    assert states(orch, folder, lead) == {"frontend": "failed"}


def test_without_a_command_any_more_the_chat_forgets_it(orch: Orchestrator, folder: str) -> None:
    orch.confirm_project_setup(folder, "frontend", "false")
    lead, _, _ = chat(orch, folder)
    orch.confirm_project_setup(folder, "frontend", "")
    run = finish(orch, orch.send(lead.id, "more"))
    assert "set up" not in prompt_of(run) and states(orch, folder, lead) == {}


def test_what_it_printed_is_shown_without_colours_and_tokens() -> None:
    token = "ghp_" + "a" * 36
    text = f"\x1b[32mdone\x1b[0m\r\n10%\r50%\r100%\n{token}\n"
    shown = running._plain(text)
    assert shown.startswith("done\n100%\n") and token not in shown


# -- over HTTP -------------------------------------------------------------------------


def test_the_api(orch: Orchestrator, folder: str, monkeypatch: pytest.MonkeyPatch) -> None:
    headers = {"Origin": "http://127.0.0.1", "Content-Type": "application/json"}
    client = TestClient(web.app, base_url="http://127.0.0.1", headers=headers)
    path = f"/api/projects/{folder}/setup"
    assert [each["repo"] for each in client.get(path).json()["repos"]] == ["backend", "frontend"]
    assert client.post(path, json={"repo": "backend"}).status_code == 400
    kept = client.post(path, json={"repo": "backend", "command": "false"}).json()
    assert kept["repos"][0]["confirmed"]
    # Where the service holds the owner's secret, nobody else confirms what runs.
    with monkeypatch.context() as held:
        held.setattr(owner, "confirmed", lambda proof: False)
        refused = client.post(path, json={"repo": "frontend", "command": "true"})
    assert refused.status_code == 400 and "only the owner" in refused.json()["error"]

    lead, _, _ = chat(orch, folder)
    of_chat = f"/api/projects/{folder}/chats/{lead.id}/setup"
    assert client.get(of_chat).json()["repos"][0]["state"] == "failed"
    assert client.get(f"{of_chat}/output?repo=backend").json() == {"text": "", "cut": False}
    assert client.get(f"{of_chat}/output?repo=other").status_code == 400
    assert client.post(of_chat, json={"answer": "later"}).status_code == 400
    answered = client.post(of_chat, json={"answer": "skip"}).json()
    assert answered["repos"][0]["state"] == "skipped"
    assert orch.wait([lead.id], timeout=60)[0]
