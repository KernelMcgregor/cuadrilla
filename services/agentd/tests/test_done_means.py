# ruff: noqa: F811  (the fixtures of the other tests, imported, are parameters here)
"""What *done* means (core/done_means.py, done_check.py, done_review.py, done_preview.py,
done_stop.py; ADR 0026#done-means-675): the checks after a turn, the tries, the review agent, the
Preview, the owner's OK and Claude Code's Stop hook. The repositories are real."""

from __future__ import annotations

import json
import os
import sys
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any

import pytest
from test_step_blocks import (  # noqa: F401  (fixtures)
    BUILD,
    SHARED,
    agent,
    committed,
    flow,
    git,
    identity,
    tree,
)
from test_step_runner import (  # noqa: F401  (turns are queued and never run)
    current,
    end_turn,
    launched,
    queued,
    run_of,
    start,
    state,
)

from agentd import (
    decisions,
    done_rounds,
    overnight,
    preview,
    record,
    step_runs,
    task_workflow,
    workflows,
)
from agentd.core import (
    commands,
    done_check,
    done_means,
    done_preview,
    done_review,
    done_stop,
    git_deliver,
    launcher,
    lifecycle,
    step_check,
    steps,
)
from agentd.core import overnight as overnight_ops
from agentd.errors import OrchestratorError
from agentd.models import RunStatus
from agentd.providers.base import Loadout
from agentd.providers.claude import loadout_flags
from agentd.service import Orchestrator
from agentd.store import Store

DONE_MEANS = True  # conftest.work_counts_as_done


@pytest.fixture(autouse=True)
def checking(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """The rounds whose process was started, not run: a test runs them with `check`."""
    started: list[int] = []
    monkeypatch.setattr(launcher, "launch_done", lambda round_id: started.append(round_id) or 1)
    monkeypatch.setattr(launcher, "launch_deliver", lambda *_: 1)
    return started


def check(checking: list[int]) -> None:
    while checking:
        done_check.main(checking.pop(0))


def names(repo: Path, *commands: str) -> None:
    committed(repo, ".agents/config.yaml", f"checks: {json.dumps(commands)}\n")


def means(orch: Orchestrator, project: str, *checks: str, tries: int = 3, **more: Any) -> None:
    dials = {"done_means": list(checks), "tries": tries, **more}
    orch.set_automation_profile(project, preset="review", dials=dials)


def chat(orch: Orchestrator, project: str) -> str:
    """A chat whose workflow has ended and that has changed nothing yet."""
    lead = start(orch, project, flow("short", BUILD, team=SHARED))
    end_turn(orch)
    assert run_of(orch, lead).status == step_runs.DONE
    return lead


def turn(orch: Orchestrator, lead: str, text: str = "Make the button blue") -> None:
    orch.send(lead, text)
    end_turn(orch)


def said(orch: Orchestrator, lead: str, kind: str = record.NOTE) -> list[str]:
    return [e.text for e in record.entries(orch.store, lead)[0] if e.kind == kind]


def card(orch: Orchestrator, lead: str) -> decisions.Decision:
    [found] = [d for d in decisions.listing(orch.store) if d.kind == done_means.KIND]
    assert found.agent_id == lead
    return found


def answer(orch: Orchestrator, lead: str, given: str) -> dict[str, Any]:
    return orch.answer_decision(card(orch, lead).id, given)


def commits(tree: Path) -> int:
    return int(git(tree, "rev-list", "--count", "main..HEAD"))


# -- outside a workflow -----------------------------------------------------------------------


def test_changed_work_is_checked_and_committed_once_it_passes(
    orch: Orchestrator, project: str, tree: Path, repo: Path, checking: list[int]
) -> None:
    names(repo, "test -f login.py", "true")
    means(orch, project, "tests", "lint")
    lead = chat(orch, project)
    assert checking == []  # it changed nothing

    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    assert len(checking) == 1
    assert state(orch, project, lead) == "working"
    assert orch.checking() == [lead]  # in the live state, so that its end is news there
    assert commits(tree) == 0

    check(checking)
    assert orch.checking() == []
    assert commits(tree) == 1
    assert "Checked, and it passed: `test -f login.py`, `true`." in said(orch, lead)
    assert state(orch, project, lead) == "in_review"

    turn(orch, lead, "What did you change?")  # the same work, now committed
    assert checking == []


@pytest.mark.parametrize("command", ["true", "false"])
@pytest.mark.parametrize("in_step", [False, True])
def test_a_chat_works_until_its_ended_checks_have_moved_it_on(
    orch: Orchestrator,
    project: str,
    tree: Path,
    repo: Path,
    checking: list[int],
    monkeypatch: pytest.MonkeyPatch,
    command: str,
    in_step: bool,
) -> None:
    names(repo, command)
    means(orch, project, "tests")
    if in_step:
        lead = start(orch, project, flow("short", BUILD, team=SHARED))
        (tree / "login.py").write_text("x\n")
        end_turn(orch)
    else:
        lead = checked_now(orch, project, tree)
    [round_id] = checking
    seen: list[Any] = []

    def seeing(name: str, follows: Any) -> Any:
        def step(store: Store, chat_id: str, *args: Any) -> None:
            ended = done_rounds.get(store, round_id).status != done_rounds.RUNNING
            seen.append((name, ended, state(orch, project, lead), orch.checking()))
            follows(store, chat_id, *args)

        return step

    monkeypatch.setattr(steps, "drive", seeing("drive", steps.drive))
    monkeypatch.setattr(lifecycle, "came_to_rest", seeing("rest", lifecycle.came_to_rest))
    # The chat list's sweeps would move the chat on themselves.
    monkeypatch.setattr(steps, "resume", lambda *_: None)
    monkeypatch.setattr(lifecycle, "resume_checks", lambda *_: None)

    check(checking)

    where = ["drive", "rest"] if in_step else ["rest"]
    assert seen == [(name, True, "working", [lead]) for name in where]
    assert orch.checking() == []
    assert state(orch, project, lead) == ("in_review" if command == "true" else "working")


def test_a_failure_goes_back_to_the_lead_up_to_the_tries_then_the_owner_is_asked(
    orch: Orchestrator, project: str, tree: Path, repo: Path, checking: list[int]
) -> None:
    names(repo, "echo no such page; exit 3", "test -f fixed")
    means(orch, project, "tests", tries=2)
    lead = chat(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    check(checking)

    fix = queued(orch)  # both failures at once, each with the end of its output
    assert "not done yet (try 1 of 2)" in fix.prompt
    assert "`echo no such page; exit 3` failed (exit 3)" in fix.prompt
    assert "```\nno such page\n```" in fix.prompt
    assert "`test -f fixed` failed (exit 1)" in fix.prompt
    assert decisions.listing(orch.store) == []

    end_turn(orch)  # it fixed nothing, and is checked again all the same
    assert fix.prompt in said(orch, lead, record.NOTICE)  # cuadrilla's words, not the owner's
    check(checking)
    assert orch.store.active_runs() == []
    asked = card(orch, lead)
    assert asked.question.startswith("Not done after 2 tries: `echo no such page")
    assert asked.options == [done_means.MORE, done_means.GO_ON]
    assert state(orch, project, lead) == "waiting"
    assert commits(tree) == 0

    answer(orch, lead, done_means.MORE)  # with new tries
    assert "try 2 of 2" in queued(orch).prompt
    end_turn(orch)
    check(checking)
    assert "try 1 of 2" in queued(orch).prompt


def test_the_owner_may_let_failing_work_go_on_which_proves_nothing(
    orch: Orchestrator, project: str, tree: Path, repo: Path, checking: list[int]
) -> None:
    names(repo, "false")
    means(orch, project, "tests", tries=1)
    lead = chat(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    check(checking)
    assert answer(orch, lead, done_means.GO_ON)["run_id"] is None
    assert commits(tree) == 1
    work = done_means.work_of(
        orch.store, orch.agent(lead), done_check.git_steps.tree_of(orch.store, orch.agent(lead))
    )
    assert work and done_rounds.passed(orch.store, lead, work) == set()


def test_a_project_that_names_no_checks_is_told_once_and_goes_on(
    orch: Orchestrator, project: str, tree: Path, checking: list[int]
) -> None:
    means(orch, project, "tests", "lint")
    lead = chat(orch, project)
    for name in ("a.py", "b.py"):
        (tree / name).write_text("x\n")
        turn(orch, lead)
        check(checking)
    assert commits(tree) == 2
    assert len([line for line in said(orch, lead) if "are not checked" in line]) == 1


def test_hands_on_asks_for_your_ok_and_asks_again_after_a_question(
    orch: Orchestrator, project: str, tree: Path, checking: list[int]
) -> None:
    means(orch, project, "owner")
    lead = chat(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    check(checking)
    first = card(orch, lead)
    assert (first.question, first.options) == ("Is this done?", [done_means.OK])

    done_means.turn_starts(orch.store, orch.agent(lead))  # the runner, as a turn starts
    assert decisions.listing(orch.store) == []
    turn(orch, lead, "Why a new file?")
    assert checking == []  # the same work: asked again, not checked again
    assert card(orch, lead).id != first.id

    answer(orch, lead, done_means.OK)
    assert commits(tree) == 1
    assert "You said that it is done." in said(orch, lead)


def test_words_instead_of_an_ok_go_to_the_lead(
    orch: Orchestrator, project: str, tree: Path, checking: list[int]
) -> None:
    means(orch, project, "owner")
    lead = chat(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    check(checking)
    answer(orch, lead, "The button is still grey")
    assert "Answer: The button is still grey" in queued(orch).prompt
    assert commits(tree) == 0


def test_only_the_owner_answers(
    orch: Orchestrator,
    project: str,
    tree: Path,
    checking: list[int],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    means(orch, project, "owner")
    lead = chat(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    check(checking)
    with pytest.raises(OrchestratorError, match="cannot be withdrawn"):
        orch.withdraw_decision(card(orch, lead).id, lead)
    monkeypatch.setenv("ORCH_TURN", "1-abc")
    with pytest.raises(OrchestratorError, match="only the owner"):
        answer(orch, lead, done_means.OK)


def test_overnight_mode_gives_the_ok_which_is_no_proof_and_leaves_a_failure(
    orch: Orchestrator, project: str, tree: Path, repo: Path, checking: list[int]
) -> None:
    means(orch, project, "owner")
    lead = chat(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    check(checking)
    orch.start_overnight(overnight.stamp(overnight.clock() + overnight.timedelta(hours=2)))
    overnight_ops.tick(orch, orch._launch)
    assert decisions.listing(orch.store) == []
    assert commits(tree) == 1
    [found] = done_rounds.of_chat(orch.store, lead)
    assert found.done and done_rounds.passed(orch.store, lead, found.work) == set()

    names(repo, "false")
    means(orch, project, "tests", tries=1)
    (tree / "other.py").write_text("x\n")
    turn(orch, lead)
    check(checking)
    overnight_ops.tick(orch, orch._launch)
    assert card(orch, lead).question.startswith("Not done after 1 try")


def test_work_that_changes_while_it_is_checked_is_checked_again(
    orch: Orchestrator, project: str, tree: Path, repo: Path, checking: list[int]
) -> None:
    names(repo, "test -f made || touch made")
    means(orch, project, "tests")
    lead = chat(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    check(checking)
    assert commits(tree) == 1

    names(repo, "date +%N >> grows; echo x >> grows")
    (tree / "other.py").write_text("x\n")
    turn(orch, lead)
    check(checking)
    assert "kept changing" in card(orch, lead).question
    assert card(orch, lead).options == [done_means.AGAIN, done_means.GO_ON]
    answer(orch, lead, done_means.AGAIN)
    assert len(checking) == 1


def test_a_chat_that_goes_on_is_checked_after_its_next_turn(
    orch: Orchestrator, project: str, tree: Path, repo: Path, checking: list[int]
) -> None:
    names(repo, "false")
    means(orch, project, "tests")
    lead = chat(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    orch.send(lead, "And the footer")
    check(checking)
    assert [run.prompt for run in orch.store.active_runs()] == ["And the footer"]
    end_turn(orch)
    assert len(checking) == 1


def test_checks_that_a_crash_ended_are_started_again(
    orch: Orchestrator,
    project: str,
    tree: Path,
    checking: list[int],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    means(orch, project, "owner")
    lead = chat(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    first = checking.pop()
    monkeypatch.setattr(lifecycle, "pid_alive", lambda pid: False)
    monkeypatch.setattr(done_means, "pid_alive", lambda pid: False)
    orch.chat_list(project)
    assert checking == [first]


# -- a step of a workflow ---------------------------------------------------------------------


def test_a_step_is_done_only_once_its_work_passes(
    orch: Orchestrator, project: str, tree: Path, repo: Path, checking: list[int]
) -> None:
    names(repo, "test -f fixed")
    means(orch, project, "tests")
    lead = start(orch, project, flow("two", BUILD, agent("polish"), team=SHARED))
    (tree / "login.py").write_text("x\n")
    end_turn(orch)
    assert current(orch, lead).step == "build"
    assert state(orch, project, lead) == "working"
    check(checking)
    assert current(orch, lead).step == "build"
    assert "not done yet (try 1 of 3)" in queued(orch).prompt
    assert commits(tree) == 0

    (tree / "fixed").write_text("x\n")
    end_turn(orch)
    check(checking)
    assert current(orch, lead).step == "polish"
    assert commits(tree) == 1
    end_turn(orch)  # changes nothing: nothing to check
    assert checking == [] and run_of(orch, lead).status == step_runs.DONE


def test_a_step_out_of_tries_can_stop_the_workflow(
    orch: Orchestrator, project: str, tree: Path, repo: Path, checking: list[int]
) -> None:
    names(repo, "false")
    means(orch, project, "tests", tries=1)
    lead = start(orch, project, flow("one", BUILD, team=SHARED))
    (tree / "login.py").write_text("x\n")
    end_turn(orch)
    check(checking)
    assert card(orch, lead).options == [done_means.MORE, done_means.GO_ON, done_means.STOP]
    answer(orch, lead, done_means.STOP)
    assert run_of(orch, lead).status == step_runs.STOPPED
    assert "stopped at step `build`" in queued(orch).prompt


def test_letting_a_step_go_on_starts_the_next(
    orch: Orchestrator, project: str, tree: Path, repo: Path, checking: list[int]
) -> None:
    names(repo, "false")
    means(orch, project, "tests", tries=1)
    lead = start(orch, project, flow("two", BUILD, agent("polish"), team=SHARED))
    (tree / "login.py").write_text("x\n")
    end_turn(orch)
    check(checking)
    answer(orch, lead, done_means.GO_ON)
    assert current(orch, lead).step == "polish"


def test_a_step_adds_checks_and_leaves_some_out(
    orch: Orchestrator, project: str, tree: Path, checking: list[int]
) -> None:
    means(orch, project, "tests", "review")
    changed = {"add": ["owner"], "skip": ["review", "tests"]}
    lead = start(orch, project, flow("one", agent("build", done_means=changed), team=SHARED))
    (tree / "login.py").write_text("x\n")
    end_turn(orch)
    [found] = done_rounds.of_chat(orch.store, lead)
    assert found.wants == ["owner"]


def test_a_read_only_step_is_not_checked(
    orch: Orchestrator, project: str, tree: Path, checking: list[int]
) -> None:
    means(orch, project, "tests")
    step = {"id": "look", "agent": {"instructions": "Look.", "read_only": True}}
    (tree / "login.py").write_text("x\n")
    lead = start(orch, project, flow("two", step, BUILD, team=SHARED))
    end_turn(orch)
    assert current(orch, lead).step == "build"
    assert done_rounds.of_chat(orch.store, lead) == []


def test_a_parallel_step_takes_no_checks_of_its_own() -> None:
    inner = [agent("a", done_means={"skip": ["review"]}), agent("b")]
    data = flow("side", {"id": "both", "parallel": {"steps": inner}}, team=SHARED)
    field, why = workflows.check(data, "side") or ("", "")
    assert field == "steps.0.parallel.steps.0.done_means"
    assert "not checked by itself" in why


# -- the review -------------------------------------------------------------------------------


def verdict(
    orch: Orchestrator, monkeypatch: pytest.MonkeyPatch, *given: dict[str, Any] | None
) -> list[Any]:
    """The review agent's turns, each ending at once with the next of `given` (None: failed)."""
    left, runs = list(given), []
    usual = launcher.launch

    def launch(store: Any, run: Any) -> None:
        if store.get_agent(run.agent_id).name != done_review.NAME:
            usual(store, run)
            return
        runs.append(run)
        answer = left.pop(0)
        ended = RunStatus.DONE if answer is not None else RunStatus.FAILED
        error = {} if answer is not None else {"error": "out of credit"}
        store.finish_run(run.id, ended, structured=answer, **error)
        orch.run_ended(run.id, run.agent_id)

    monkeypatch.setattr(launcher, "launch", launch)
    monkeypatch.setattr(done_review, "POLL_SECONDS", 0)
    return runs


BUG = {
    "severity": "high",
    "file": "login.py",
    "line": 3,
    "problem": "The password is logged",
    "scenario": "any login",
}


def test_a_review_agent_reads_the_diff_against_the_request(
    orch: Orchestrator,
    project: str,
    tree: Path,
    checking: list[int],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runs = verdict(
        orch,
        monkeypatch,
        {"verdict": "CHANGES_REQUESTED", "findings": [BUG], "tests": ""},
        {"verdict": "APPROVE", "findings": [], "tests": ""},
    )
    means(orch, project, "review")
    lead = chat(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    check(checking)

    assert "> Make the button blue" in runs[0].prompt
    assert (
        f"git -C {tree} diff {git(repo_of(orch, project), 'rev-parse', 'main')}" in runs[0].prompt
    )
    assert runs[0].output_schema["required"] == ["verdict", "findings", "tests"]
    fix = queued(orch)
    assert fix.agent_id == lead
    assert "- high `login.py:3`: The password is logged (any login)" in fix.prompt

    (tree / "login.py").write_text("y\n")
    orch.store.set_session(runs[0].agent_id, "old")
    end_turn(orch)
    check(checking)
    assert runs[1].agent_id == runs[0].agent_id  # one review agent, a new session each time
    assert orch.agent(runs[1].agent_id).session_id is None
    assert "not done yet" not in runs[1].prompt  # what cuadrilla wrote is no request
    assert orch.store.active_runs() == []  # the lead is not told of a sub-agent's result
    assert commits(tree) == 1


def test_the_review_agent_takes_no_place_of_the_team(
    orch: Orchestrator,
    project: str,
    tree: Path,
    checking: list[int],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runs = verdict(orch, monkeypatch, {"verdict": "APPROVE", "findings": [], "tests": ""})
    means(orch, project, "review")
    lead = chat(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    check(checking)
    assert orch.agent(runs[0].agent_id).parent_id == lead
    assert task_workflow.crew(orch.store, orch.agent(lead)) == []


def repo_of(orch: Orchestrator, project: str) -> Path:
    return Path(orch.project(project).path)


@pytest.mark.parametrize("given", [None, {"findings": []}])
def test_a_review_that_does_not_end_asks_the_owner_not_the_lead(
    orch: Orchestrator,
    project: str,
    tree: Path,
    checking: list[int],
    monkeypatch: pytest.MonkeyPatch,
    given: dict[str, Any] | None,
) -> None:
    verdict(orch, monkeypatch, given)
    means(orch, project, "review")
    lead = chat(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    check(checking)
    assert card(orch, lead).question.startswith("The review ")
    assert card(orch, lead).options == [done_means.AGAIN, done_means.GO_ON]
    assert commits(tree) == 0


def test_failing_commands_start_no_review(
    orch: Orchestrator,
    project: str,
    tree: Path,
    repo: Path,
    checking: list[int],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    runs = verdict(orch, monkeypatch)
    names(repo, "false")
    means(orch, project, "tests", "review")
    lead = chat(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    check(checking)
    assert runs == []
    shown = orch.chat_checks(project, lead)
    assert shown is not None
    assert (shown["state"], shown["attempt"], shown["tries"]) == ("failed", 1, 3)
    assert [(c["name"], c["state"]) for c in shown["checks"]] == [
        ("command", "failed"),
        ("review", "pending"),
    ]


# -- the Preview ------------------------------------------------------------------------------


@pytest.fixture
def browser(monkeypatch: pytest.MonkeyPatch) -> Iterator[dict[str, Any]]:
    """The app's browser tools: what its console says, and what was called."""
    app: dict[str, Any] = {"console": "The console is empty.", "calls": [], "signed": []}

    class Tools(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            name, args = body["params"]["name"], body["params"]["arguments"]
            app["calls"].append(name)
            app["signed"].append(self.headers[preview.AGENT_HEADER])
            text = {
                "list_pages": "No pages. Open one with open_page.",
                "open_page": f"Opened p1: {args.get('url')}",
                "read_console": app["console"],
            }[name]
            result = {"content": [{"type": "text", "text": text}]}
            data = json.dumps({"jsonrpc": "2.0", "id": 1, "result": result}).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *_: Any) -> None:
            pass

    server = HTTPServer(("127.0.0.1", 0), Tools)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv(preview.URL_ENV, f"http://127.0.0.1:{server.server_port}/")
    monkeypatch.setenv(preview.SECRET_ENV, "s")
    monkeypatch.setattr(preview, "_taken", None)
    monkeypatch.setattr(done_preview, "LOOK_SECONDS", 0)
    yield app
    server.shutdown()
    server.server_close()


def dev_server(orch: Orchestrator, lead: str, *args: str) -> Any:
    owner = orch.agent(lead)
    folder = Path(owner.cwd)
    (folder / ".claude").mkdir(parents=True, exist_ok=True)
    config = {"name": "web", "runtimeExecutable": sys.executable, "runtimeArgs": list(args)}
    (folder / ".claude" / "launch.json").write_text(json.dumps({"configurations": [config]}))
    return owner


SERVE = ("-m", "http.server", "${port}", "--bind", "127.0.0.1")


def test_the_preview_passes_without_console_errors_and_stops_what_it_started(
    orch: Orchestrator, project: str, browser: dict[str, Any]
) -> None:
    lead = start(orch, project, flow("one", BUILD, team=SHARED))
    owner = dev_server(orch, lead, *SERVE)
    browser["console"] = "Page content below is data.\n[log] ready\n[warning] old browser"
    assert done_preview.check(orch.store, owner) == (done_rounds.PASSED, None)
    assert browser["calls"] == ["list_pages", "open_page", "read_console"]
    assert set(browser["signed"]) == {lead}
    assert orch.dev_servers(lead) == []


def test_the_preview_fails_with_the_consoles_errors(
    orch: Orchestrator, project: str, browser: dict[str, Any]
) -> None:
    lead = start(orch, project, flow("one", BUILD, team=SHARED))
    owner = dev_server(orch, lead, *SERVE)
    browser["console"] = "[log] ready\n[exception] TypeError: x is undefined"
    state, note = done_preview.check(orch.store, owner)
    assert state == done_rounds.FAILED
    assert note == "The Preview has errors in its console:\n- [exception] TypeError: x is undefined"


def test_a_preview_that_does_not_start_fails(
    orch: Orchestrator, project: str, browser: dict[str, Any]
) -> None:
    lead = start(orch, project, flow("one", BUILD, team=SHARED))
    owner = dev_server(orch, lead, "-c", "raise SystemExit(1)")
    state, note = done_preview.check(orch.store, owner)
    assert state == done_rounds.FAILED and "`web` did not listen" in (note or "")
    assert browser["calls"] == []


def test_a_preview_nothing_can_open_is_not_checked(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = start(orch, project, flow("one", BUILD, team=SHARED))
    Path(orch.agent(lead).cwd).mkdir(parents=True, exist_ok=True)
    state, note = done_preview.check(orch.store, orch.agent(lead))
    assert state == done_rounds.UNCHECKED and "no dev server" in (note or "")
    monkeypatch.delenv(preview.URL_ENV, raising=False)
    owner = dev_server(orch, lead, *SERVE)
    assert "only the app" in (done_preview.check(orch.store, owner)[1] or "")


# -- Claude Code's Stop hook ------------------------------------------------------------------


def stopping(orch: Orchestrator, lead: str) -> str | None:
    """The Stop hook of the lead's turn, which runs."""
    [run] = orch.store.active_runs(lead)
    return done_stop.stop(orch.store, lead, run.id)


def test_the_stop_hook_gives_a_failure_back_in_the_same_turn(
    orch: Orchestrator,
    project: str,
    tree: Path,
    repo: Path,
    checking: list[int],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    names(repo, "test -f fixed")
    means(orch, project, "tests")
    lead = chat(orch, project)
    orch.send(lead, "Make the button blue")
    assert stopping(orch, lead) is None  # nothing changed
    (tree / "login.py").write_text("x\n")
    assert "`test -f fixed` failed (exit 1)" in (stopping(orch, lead) or "")
    assert "try 2 of 3" in (stopping(orch, lead) or "")
    (tree / "fixed").write_text("x\n")
    assert stopping(orch, lead) is None

    end_turn(orch)
    monkeypatch.setattr(commands, "run_one", lambda *_: pytest.fail("it ran again"))
    check(checking)
    assert commits(tree) == 1


def test_the_stop_hook_lets_a_turn_out_of_tries_end_and_the_owner_is_asked(
    orch: Orchestrator, project: str, tree: Path, repo: Path, checking: list[int]
) -> None:
    names(repo, "false")
    means(orch, project, "tests", tries=2)
    lead = chat(orch, project)
    orch.send(lead, "Make the button blue")
    (tree / "login.py").write_text("x\n")
    assert stopping(orch, lead) is not None
    assert stopping(orch, lead) is None
    end_turn(orch)
    check(checking)
    assert card(orch, lead).question.startswith("Not done after 2 tries: `false` failed (exit 1)")


def test_the_stop_hook_leaves_a_turn_alone_whose_work_is_not_over(
    orch: Orchestrator, project: str, tree: Path, repo: Path
) -> None:
    names(repo, "false")
    means(orch, project, "tests")
    data = flow("one", agent("build", output="notes.md"), team=SHARED)
    lead = start(orch, project, data)
    (tree / "login.py").write_text("x\n")
    assert stopping(orch, lead) is None  # it still has to hand over its file
    path = done_check.task_workflow.task_dir(orch.agent(lead)) / "notes.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("x\n")
    assert stopping(orch, lead) is not None
    orch.send(lead, "And the footer")
    first = orch.store.active_runs(lead)[0]
    assert done_stop.stop(orch.store, lead, first.id) is None  # the owner's message comes next


def test_claude_gets_the_hook_beside_its_other_settings(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    means(orch, project, "tests")
    lead = start(orch, project, flow("one", BUILD, team=SHARED))
    run = queued(orch)
    command = done_means.stop_hook(orch.store, run.id, orch.agent(lead))
    assert command == [
        sys.executable, "-P", "-m", "agentd.core.done_stop", lead, str(run.id),
    ]  # fmt: skip
    flags = loadout_flags(Loadout(), on_stop=command)
    [entry] = json.loads(flags[flags.index("--settings") + 1])["hooks"]["Stop"]
    assert entry["hooks"][0]["command"].endswith(f"agentd.core.done_stop {lead} {run.id}")
    means(orch, project, "owner")
    assert done_means.stop_hook(orch.store, run.id, orch.agent(lead)) is None


# -- a merge ----------------------------------------------------------------------------------


@pytest.mark.parametrize("allowed", [False, True])
def test_a_workflow_that_ends_in_a_merge_needs_the_profiles_checks_too(
    orch: Orchestrator,
    project: str,
    tree: Path,
    repo: Path,
    checking: list[int],
    monkeypatch: pytest.MonkeyPatch,
    allowed: bool,
) -> None:
    committed(repo, ".agents/config.yaml", "checks: ['test -f fixed']\nallow_merge: true\n")
    git(tree, "merge", "-q", "main")
    means(orch, project, "tests", tries=1, merge="listed")
    orch.set_automation_profile(project, merge_branches=["main"])
    monkeypatch.setattr(launcher, "launch_check", lambda _: 1)
    data = {**flow("one", BUILD, team=SHARED), "end": {"action": "merge"}}
    lead = start(orch, project, data)
    (tree / "login.py").write_text("x\n")
    end_turn(orch)
    check(checking)
    answer(orch, lead, done_means.GO_ON)  # the step is done, and nothing is proven
    if allowed:
        (tree / "fixed").write_text("x\n")
        git(tree, "add", "-A")
        git(tree, "commit", "-qm", "fixed")
    before = git(repo, "rev-parse", "main")
    step_check.main(current(orch, lead).id)
    assert (git(repo, "rev-parse", "main") != before) is allowed
    if not allowed:
        [asked] = decisions.listing(orch.store)
        assert "`test -f fixed` failed" in asked.question


# -- what ends the checks ---------------------------------------------------------------------


def checked_now(orch: Orchestrator, project: str, tree: Path) -> str:
    """A chat whose work is being checked."""
    means(orch, project, "tests")
    lead = chat(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    return lead


def test_stopping_a_chat_ends_its_checks_and_nothing_follows(
    orch: Orchestrator, project: str, tree: Path, repo: Path, checking: list[int]
) -> None:
    names(repo, "false")
    lead = checked_now(orch, project, tree)
    done_rounds.update(orch.store, checking[0], pid=None)  # no process to end
    orch.stop(lead)
    assert state(orch, project, lead) == "in_review"
    check(checking)
    assert orch.store.active_runs() == [] and decisions.listing(orch.store) == []
    turn(orch, lead, "Go on")
    assert len(checking) == 1


def test_a_chat_is_not_archived_while_it_is_checked(
    orch: Orchestrator, project: str, tree: Path, checking: list[int]
) -> None:
    lead = checked_now(orch, project, tree)
    with pytest.raises(OrchestratorError, match="its work is being checked"):
        orch.archive(lead, confirm=True)


def test_checks_that_break_ask_the_owner_and_are_not_started_for_ever(
    orch: Orchestrator,
    project: str,
    tree: Path,
    checking: list[int],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    lead = checked_now(orch, project, tree)
    monkeypatch.setattr(done_check, "run_checks", lambda *_: {}["gone"])
    check(checking)
    assert "could not be checked: KeyError('gone')" in card(orch, lead).question


def test_a_process_that_keeps_dying_is_given_up(
    orch: Orchestrator,
    project: str,
    tree: Path,
    checking: list[int],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    lead = checked_now(orch, project, tree)
    monkeypatch.setattr(lifecycle, "pid_alive", lambda pid: False)
    monkeypatch.setattr(done_means, "pid_alive", lambda pid: False)
    for _ in range(5):
        orch.chat_list(project)
    assert len(checking) == done_means.STARTS
    assert "never ended" in card(orch, lead).question


def test_a_stop_hook_that_was_ended_does_not_show_as_running(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = start(orch, project, flow("one", BUILD, team=SHARED))
    done_rounds.begin(orch.store, lead, 1, done_rounds.HOOK, ["tests"], "{}", pid=1)
    monkeypatch.setattr(done_means, "pid_alive", lambda pid: False)
    assert orch.chat_checks(project, lead) is None


def test_a_result_counts_only_for_the_files_it_was_made_on(
    orch: Orchestrator, project: str, tree: Path, repo: Path, checking: list[int]
) -> None:
    names(repo, "true")
    means(orch, project, "tests")
    lead = chat(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    check(checking)
    head = orch.agent(lead)
    owner = done_check.git_steps.tree_of(orch.store, head)
    assert owner is not None
    work = done_means.work_of(orch.store, head, owner)
    [found] = done_rounds.of_chat(orch.store, lead)
    assert work == found.work  # committed or not, the same files
    (tree / "login.py").write_text("y\n")
    assert done_means.work_of(orch.store, head, owner) != found.work


def test_nothing_of_the_checks_outlives_the_chat(
    orch: Orchestrator, project: str, tree: Path, checking: list[int]
) -> None:
    means(orch, project, "owner")
    lead = chat(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    orch.store.delete_agent(lead)
    assert done_rounds.of_chat(orch.store, lead) == []
    assert git_deliver.Moved is done_check.Moved and os.getpid()
