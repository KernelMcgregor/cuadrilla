"""Gates, loops and parallel steps in the step runner (core/steps.py, core/step_parallel.py,
core/step_check.py; docs/workflows.md#blocks)."""

from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

import pytest
from test_step_runner import (
    current,
    end_turn,
    hand_over,
    launched,  # noqa: F401  (turns are queued and never run)
    open_step_decision,
    queued,
    run_of,
    start,
    state,
)

from agentd import decisions, mcp_server, owner, record, runner, step_runs, task_workflow
from agentd.core import archive, commands, folders, inbox, launcher, step_check, steps
from agentd.errors import OrchestratorError
from agentd.models import Agent, RunStatus
from agentd.service import Orchestrator
from agentd.store import Store

SHARED = {"worktrees": "shared"}


def flow(name: str, *blocks: dict[str, Any], **more: Any) -> dict[str, Any]:
    return {
        "name": name,
        "description": "A test's.",
        "steps": list(blocks),
        "end": {"action": "none"},
        **more,
    }


def agent(step: str, **more: Any) -> dict[str, Any]:
    return {"id": step, "agent": {"instructions": f"Do {step}."}, **more}


SPEC = agent("spec", output="spec.md")
BUILD = agent("build")


def brief(orch: Orchestrator, agent_id: str) -> str:
    return task_workflow.brief(orch.store, orch.agent(agent_id))


def ran(orch: Orchestrator, lead: str) -> list[str]:
    rows = step_runs.steps_of(orch.store, run_of(orch, lead).id)
    return [row.step for row in rows if row.block is None]


def answer(orch: Orchestrator, lead: str, given: str) -> dict[str, Any]:
    return orch.answer_decision(open_step_decision(orch, lead).id, given)


def notes(orch: Orchestrator, lead: str) -> list[str]:
    entries, _ = record.entries(orch.store, lead)
    return [entry.text for entry in entries if entry.kind == record.NOTE]


def move_back(orch: Orchestrator) -> None:
    with orch.store.connection() as conn:
        conn.execute("UPDATE step_runs SET started_at = '2026-01-01T00:00:00+00:00'")


# -- gates ------------------------------------------------------------------------------------


def gated(**gate: Any) -> dict[str, Any]:
    ask = {"show": "spec.md", "ask": "Approve the spec?", **gate}
    return flow("gated", SPEC, {"id": "ok", "gate": ask}, BUILD)


def at_gate(orch: Orchestrator, project: str, **gate: Any) -> str:
    lead = start(orch, project, gated(**gate))
    hand_over(orch, lead)
    end_turn(orch)
    return lead


def test_a_gate_waits_on_you_and_approving_starts_the_next_step(
    orch: Orchestrator, project: str
) -> None:
    lead = at_gate(orch, project)

    assert orch.store.active_runs() == []
    assert state(orch, project, lead) == "waiting"
    asked = open_step_decision(orch, lead)
    assert asked.question.startswith("Approve the spec? (read ")
    assert asked.question.endswith(f".agents/tasks/{lead}/spec.md)")
    assert asked.options == [steps.APPROVE, steps.SEND_BACK, steps.STOP]
    assert "waits for your answer" in inbox.without_answer(orch.store, asked, "x")

    result = answer(orch, lead, "1")

    assert result["run_id"] is None  # the answer itself starts no turn
    assert current(orch, lead).step == "build"
    assert queued(orch).prompt.startswith("Step `build` (2 of 2) of the workflow `gated` starts")
    assert "Gate `ok`, you chose: Approve" in notes(orch, lead)


def test_a_gate_sent_back_runs_the_step_before_it_again_with_your_comment(
    orch: Orchestrator, project: str
) -> None:
    lead = at_gate(orch, project)
    answer(orch, lead, "Send back\nName the tables.\nAnd the owner.")

    assert ran(orch, lead) == ["spec", "ok", "spec"]
    assert "starts again" in queued(orch).prompt
    text = brief(orch, lead)
    assert "sent the work back at the gate `ok`, saying:\n\n> Name the tables.\n> And the" in text
    old = task_workflow.task_dir(orch.agent(lead)) / "history"
    assert [path.name for path in old.rglob("*.md")] == ["spec.md"]  # the version you saw

    end_turn(orch)
    assert ran(orch, lead) == ["spec", "ok", "spec", "ok"]  # it asks again
    answer(orch, lead, steps.APPROVE)
    assert "sent the work back" not in brief(orch, lead)  # build is no part of that round


def test_words_that_are_no_option_never_approve(orch: Orchestrator, project: str) -> None:
    lead = at_gate(orch, project)
    with pytest.raises(OrchestratorError, match="'Approve' takes no comment"):
        answer(orch, lead, "Approve\nbut rename the table")
    answer(orch, lead, "Rename the table")
    assert current(orch, lead).step == "spec"
    assert "> Rename the table" in brief(orch, lead)


def test_stopping_at_a_gate_ends_the_run(orch: Orchestrator, project: str) -> None:
    lead = at_gate(orch, project)
    answer(orch, lead, steps.STOP)
    assert run_of(orch, lead).status == step_runs.STOPPED
    assert "stopped at step `ok`" in queued(orch).prompt


def test_only_the_owner_answers_a_gate(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = at_gate(orch, project)
    asked = open_step_decision(orch, lead)
    for who in (lead, ""):
        with pytest.raises(OrchestratorError, match="cannot be withdrawn"):
            orch.withdraw_decision(asked.id, who)
    monkeypatch.setenv("ORCH_TURN", "1-abc")  # the command line, from an agent's shell
    with pytest.raises(OrchestratorError, match="only the owner"):
        orch.answer_decision(asked.id, "Approve")
    assert current(orch, lead).status == step_runs.WAITING

    # The app's service holds the owner's secret: without it, ORCH_TURN unset or not, refused.
    monkeypatch.delenv("ORCH_TURN")
    monkeypatch.setenv(owner.ENV, "s3cret")
    for proof in (None, "guess"):
        with pytest.raises(OrchestratorError, match="answer it in the app"):
            orch.answer_decision(asked.id, "Approve", proof=proof)
    assert current(orch, lead).status == step_runs.WAITING
    orch.answer_decision(asked.id, "Approve", proof="s3cret")
    assert current(orch, lead).status != step_runs.WAITING


def test_a_message_at_a_gate_is_answered_and_the_next_step_waits_for_that_turn(
    orch: Orchestrator, project: str
) -> None:
    lead = at_gate(orch, project)
    orch.send(lead, "Why two tables?")
    assert "waits at the gate `ok`" in brief(orch, lead)

    answer(orch, lead, steps.APPROVE)
    assert current(orch, lead).step == "ok"  # the lead is not seated again under its turn
    end_turn(orch)
    assert current(orch, lead).step == "build"


@pytest.mark.parametrize("then", ["approve", "stop"])
def test_a_gates_timeout_approves_or_stops(orch: Orchestrator, project: str, then: str) -> None:
    lead = at_gate(orch, project, timeout={"minutes": 30, "then": then})
    asked = open_step_decision(orch, lead)
    assert "Without an answer in 30 minutes" in inbox.without_answer(orch.store, asked, "x")
    orch.chat_list(project)
    assert current(orch, lead).status == step_runs.WAITING  # not yet

    move_back(orch)
    orch.chat_list(project)

    closed = decisions.get(orch.store, asked.id)
    assert closed is not None and closed.state == decisions.WITHDRAWN
    assert any("no answer in 30 minutes" in note for note in notes(orch, lead))
    if then == "approve":
        assert current(orch, lead).step == "build"
    else:
        assert run_of(orch, lead).status == step_runs.STOPPED
        assert orch.store.active_runs() == []


def test_a_gate_that_a_crash_left_unopened_is_opened_by_the_sweep(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(steps, "_open_gate", lambda *args: None)
    lead = at_gate(orch, project)
    monkeypatch.undo()
    monkeypatch.setattr(launcher, "launch", lambda store, run: None)
    monkeypatch.setattr("agentd.store.Store.reconcile", lambda self: None)
    monkeypatch.setattr(steps, "GRACE_SECONDS", 0)
    steps.resume(orch.store, orch._launch)
    assert open_step_decision(orch, lead).options[0] == steps.APPROVE


def crash_after_answer(orch: Orchestrator, agent_id: str, given: str) -> None:
    """The owner's answer is recorded, and the process dies before it is carried out."""
    asked = open_step_decision(orch, agent_id)
    assert decisions._close(orch.store, asked.id, decisions.ANSWERED, answer=given)


def test_an_answer_that_a_crash_cut_off_is_carried_out_by_the_sweep(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = at_gate(orch, project)
    crash_after_answer(orch, lead, "Send back\nName the tables.")
    steps.resume(orch.store, orch._launch)
    assert current(orch, lead).step == "ok"  # too soon: it may be on its way
    monkeypatch.setattr(steps, "GRACE_SECONDS", 0)
    steps.resume(orch.store, orch._launch)
    assert current(orch, lead).step == "spec"
    assert "> Name the tables." in brief(orch, lead)

    end_turn(orch, RunStatus.FAILED, error="boom")
    end_turn(orch, RunStatus.FAILED, error="boom")
    crash_after_answer(orch, lead, steps.RETRY)
    steps.resume(orch.store, orch._launch)
    assert "Start step `spec` again" in queued(orch).prompt


def test_a_step_that_could_not_be_asked_about_goes_on_running(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(*args: Any) -> int:
        raise RuntimeError("the process died")

    monkeypatch.setattr(decisions, "insert", broken)
    lead = at_gate(orch, project)
    assert current(orch, lead).status == step_runs.RUNNING  # nothing half written


def test_a_step_left_between_its_row_and_its_turn_is_seated_by_the_sweep(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    data = flow("seats", SPEC, {"id": "build", "agent": {"instructions": "B", "model": "haiku"}})
    lead = start(orch, project, data)
    orch.store.set_session(lead, "spec-session")
    hand_over(orch, lead)
    real = steps._start
    monkeypatch.setattr(steps, "_start", lambda *args: None)
    end_turn(orch)
    monkeypatch.setattr(steps, "_start", real)
    monkeypatch.setattr(steps, "GRACE_SECONDS", 0)
    steps.resume(orch.store, orch._launch)
    assert (orch.agent(lead).model, orch.agent(lead).session_id) == ("haiku", None)
    assert "Step `build`" in queued(orch).prompt


# -- loops ------------------------------------------------------------------------------------


def looped(until: Any, rounds: int = 2, **loop: Any) -> dict[str, Any]:
    review = agent(
        "review",
        results=["approved", "changes_needed"],
        loop={"back_to": "build", "until": until, "max_rounds": rounds, **loop},
    )
    return flow("looped", SPEC, BUILD, review, agent("wrap"), team=SHARED)


APPROVED = {"step": "review", "result": "approved"}


def at_review(orch: Orchestrator, project: str, data: dict[str, Any]) -> str:
    lead = start(orch, project, data)
    hand_over(orch, lead)
    end_turn(orch)
    end_turn(orch)
    assert current(orch, lead).step == "review"
    return lead


def review(orch: Orchestrator, lead: str, result: str, text: str = "Read it.") -> None:
    orch.give_step_result(lead, result)
    orch.store.finish_run(queued(orch).id, RunStatus.DONE, result=text)
    orch.run_ended(orch.store.runs_of(lead)[-1].id, lead)


def test_a_loop_goes_back_until_its_result_is_given(orch: Orchestrator, project: str) -> None:
    lead = at_review(orch, project, looped(APPROVED))
    orch.store.set_session(lead, "review-1")
    review(orch, lead, "changes_needed", "The form has no label.")

    assert ran(orch, lead) == ["spec", "build", "review", "build"]
    assert orch.agent(lead).session_id is None  # a fresh context
    text = brief(orch, lead)
    assert "round 2 of the loop at step `review` (at most 2)" in text
    assert "step `review` gave `changes_needed`, not `approved`" in text
    [said] = (task_workflow.task_dir(orch.agent(lead)) / "history").rglob("answer.md")
    assert said.read_text() == "The form has no label."
    assert f"history/{said.parent.name}/answer.md" in text

    end_turn(orch)
    assert current(orch, lead).result is None  # last round's does not count for this one
    review(orch, lead, "approved")
    assert current(orch, lead).step == "wrap"
    assert "round 2" not in brief(orch, lead)


def test_a_loop_that_used_its_rounds_waits_on_you(orch: Orchestrator, project: str) -> None:
    lead = at_review(orch, project, looped(APPROVED, rounds=1))
    review(orch, lead, "changes_needed")

    asked = open_step_decision(orch, lead)
    assert "The loop at step `review` used its 1 round: step `review` gave" in asked.question
    assert asked.options == [steps.MORE, steps.GO_ON, steps.STOP]
    assert orch.store.active_runs() == []

    answer(orch, lead, steps.MORE)
    assert current(orch, lead).step == "build"
    assert "round 2" in brief(orch, lead)
    end_turn(orch)
    review(orch, lead, "changes_needed")
    assert "used its 2 rounds" in open_step_decision(orch, lead).question
    answer(orch, lead, steps.GO_ON)
    assert current(orch, lead).step == "wrap"


def test_a_loop_can_keep_each_steps_context(orch: Orchestrator, project: str) -> None:
    lead = start(orch, project, looped(APPROVED, fresh_context=False))
    hand_over(orch, lead)
    end_turn(orch)
    orch.store.set_session(lead, "build-1")
    end_turn(orch)
    assert orch.agent(lead).session_id is None  # the first round always starts fresh
    orch.store.set_session(lead, "review-1")
    review(orch, lead, "changes_needed")

    assert orch.agent(lead).session_id == "build-1"
    end_turn(orch)
    assert orch.agent(lead).session_id == "review-1"
    review(orch, lead, "approved")
    assert orch.agent(lead).session_id is None  # after the loop


def test_an_outer_loop_starts_the_inner_ones_rounds_again() -> None:
    def row(number: int, position: int, back_from: int | None = None) -> step_runs.StepRun:
        fields = (number, 1, f"s{position}", position, "done", "", None, 0, None, None)
        return step_runs.StepRun(*fields, False, False, None, None, back_from=back_from)

    rows = [row(1, 0), row(2, 1), row(3, 1, 1), row(4, 2)]
    assert step_runs.rounds(rows, 1) == 2
    rows.append(row(5, 0, 2))
    assert step_runs.rounds(rows, 1) == 1
    assert step_runs.rounds(rows, 2) == 2


@pytest.fixture
def checks(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """The checks that were started, not run: a test runs one with step_check.main."""
    started: list[int] = []
    monkeypatch.setattr(launcher, "launch_check", lambda step: started.append(step) or 999_999_999)
    return started


def test_a_loops_command_is_run_apart_and_judges_the_step(
    orch: Orchestrator, project: str, checks: list[int], repo: Path
) -> None:
    command = {"command": "echo looking; test -f fixed"}
    lead = at_review(orch, project, looped([APPROVED, command]))
    review(orch, lead, "approved")

    row = current(orch, lead)
    assert checks == [row.id]
    assert orch.store.active_runs() == []
    assert state(orch, project, lead) == "working"  # its check runs, though no agent does

    step_check.main(row.id)

    assert current(orch, lead).step == "build"
    text = brief(orch, lead)
    assert "`echo looking; test -f fixed` failed (exit 1), its output is in" in text
    [log] = (task_workflow.task_dir(orch.agent(lead)) / "history").rglob("check-1.log")
    assert log.read_text() == "looking\n"

    (repo / "fixed").touch()
    end_turn(orch)
    review(orch, lead, "approved")
    step_check.main(checks[-1])
    assert current(orch, lead).step == "wrap"


def test_a_chat_works_until_its_ended_check_has_moved_it_on(
    orch: Orchestrator, project: str, checks: list[int], monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = at_review(orch, project, looped({"command": "true"}))
    review(orch, lead, "approved")
    row = current(orch, lead)
    drive, seen = steps.drive, []

    def driving(store: Store, chat_id: str, *args: Any) -> None:
        outcome = step_runs.get_step(store, row.id).outcome
        seen.append((outcome, state(orch, project, lead), orch.checking()))
        drive(store, chat_id, *args)

    monkeypatch.setattr(steps, "drive", driving)
    monkeypatch.setattr(steps, "resume", lambda *_: None)  # the chat list's sweep drives too

    step_check.main(row.id)

    assert seen == [("passed", "working", [lead])]
    assert current(orch, lead).step == "wrap"
    assert orch.checking() == []


def test_a_check_that_fails_to_move_its_chat_on_leaves_it_not_working(
    orch: Orchestrator, project: str, checks: list[int], monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = at_review(orch, project, looped({"command": "true"}))
    review(orch, lead, "approved")
    monkeypatch.setattr(steps, "drive", lambda *_: {}["gone"])
    with pytest.raises(KeyError):
        step_check.main(current(orch, lead).id)
    assert orch.checking() == []


def test_a_result_that_fails_saves_the_command(
    orch: Orchestrator, project: str, checks: list[int]
) -> None:
    lead = at_review(orch, project, looped([{"command": "true"}, APPROVED]))
    review(orch, lead, "changes_needed")
    assert checks == []
    assert current(orch, lead).step == "build"


def test_a_check_that_died_is_started_again_by_the_sweep(
    orch: Orchestrator, project: str, checks: list[int], monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = at_review(orch, project, looped({"command": "true"}))
    review(orch, lead, "approved")
    monkeypatch.setattr(steps, "GRACE_SECONDS", 0)
    steps.resume(orch.store, orch._launch)  # its pid is no process
    assert checks == [current(orch, lead).id] * 2


def committed(repo: Path, name: str, text: str) -> None:
    (repo / name).parent.mkdir(parents=True, exist_ok=True)
    (repo / name).write_text(text)
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", name)


def test_checks_pass_runs_the_checks_the_default_branch_names(
    orch: Orchestrator, project: str, checks: list[int], repo: Path
) -> None:
    committed(repo, ".agents/config.yaml", "checks: ['true', test -f fixed]\n")
    lead = at_review(orch, project, looped("checks_pass"))
    review(orch, lead, "approved")
    step_check.main(current(orch, lead).id)

    assert current(orch, lead).step == "build"
    assert "`test -f fixed` failed (exit 1), its output is in" in brief(orch, lead)

    (repo / "fixed").touch()
    end_turn(orch)
    review(orch, lead, "approved")
    step_check.main(checks[-1])
    assert current(orch, lead).step == "wrap"


def test_checks_pass_without_checks_fails(
    orch: Orchestrator, project: str, checks: list[int]
) -> None:
    lead = at_review(orch, project, looped("checks_pass"))
    review(orch, lead, "approved")
    step_check.main(current(orch, lead).id)

    assert current(orch, lead).step == "build"
    assert "`checks_pass` could not be checked: the project names no checks" in brief(orch, lead)


@pytest.fixture
def tree(orch: Orchestrator, repo: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The chat's worktree, on a branch of its own from `main`."""
    path = repo.parent / "chat-tree"
    git(repo, "worktree", "add", "-q", "-b", "orch/chat", str(path), "main")
    host = Agent(
        id="host",
        name="host",
        role="worker",
        provider="fake",
        project="demo",
        cwd=str(path),
        branch="orch/chat",
    )
    monkeypatch.setattr(steps.step_parallel, "chat_tree", lambda store, lead: host)
    return path


def test_a_rule_on_the_diff_judges_a_loop(
    orch: Orchestrator, project: str, checks: list[int], tree: Path
) -> None:
    lead = at_review(orch, project, looped([APPROVED, {"max_changed_lines": 2}]))
    (tree / "big.txt").write_text("1\n2\n3\n")
    review(orch, lead, "approved")
    step_check.main(current(orch, lead).id)

    assert current(orch, lead).step == "build"
    assert "3 lines changed against `main`, more than 2" in brief(orch, lead)

    (tree / "big.txt").write_text("1\n")
    end_turn(orch)
    review(orch, lead, "approved")
    step_check.main(checks[-1])
    assert current(orch, lead).step == "wrap"


@pytest.mark.parametrize(("where", "then"), [("src/a.py", "end"), ("docs/a.md", "docs")])
def test_a_branch_takes_a_rule_on_the_diff(
    orch: Orchestrator, project: str, tree: Path, where: str, then: str
) -> None:
    route = {"cases": [{"when": {"allowed_paths": ["src/**"]}, "go_to": "end"}]}
    data = flow("routed", BUILD, {"id": "route", "branch": route}, agent("docs"), team=SHARED)
    lead = start(orch, project, data)
    committed(tree, where, "x\n")
    end_turn(orch)

    if then == "end":
        assert run_of(orch, lead).status == step_runs.DONE
    else:
        assert current(orch, lead).step == "docs"


def test_a_command_past_its_time_is_ended_with_what_it_started(tmp_path: Path) -> None:
    log = tmp_path / "out" / "check.log"
    assert commands.run_command("sleep 60 & echo $!; wait", str(tmp_path), log, 0.5) is None
    child = int(log.read_text())
    for _ in range(100):
        if subprocess.run(["ps", "-p", str(child)], capture_output=True).returncode:
            break
    else:
        pytest.fail("the command's child still runs")


# -- parallel steps ---------------------------------------------------------------------------


def fanned(wait: str = "all", **block: Any) -> dict[str, Any]:
    inner = [agent("api"), agent("web", output="web.md")]
    if wait == "first":
        inner = [agent(step, results=["good", "bad"]) for step in ("api", "web")]
    parallel = {"steps": inner, "wait": wait, **block}
    return flow("fanned", SPEC, {"id": "both", "parallel": parallel}, agent("wrap"), team=SHARED)


@pytest.fixture(autouse=True)
def identity(monkeypatch: pytest.MonkeyPatch) -> None:
    for who in ("AUTHOR", "COMMITTER"):
        monkeypatch.setenv(f"GIT_{who}_NAME", "t")
        monkeypatch.setenv(f"GIT_{who}_EMAIL", "t@example.com")


def fan_out(orch: Orchestrator, project: str, data: dict[str, Any]) -> tuple[str, Agent, Agent]:
    lead = start(orch, project, data)
    hand_over(orch, lead)
    end_turn(orch)
    api, web = agents(orch, lead)
    return lead, api, web


def agents(orch: Orchestrator, lead: str) -> list[Agent]:
    return [
        orch.agent(row.agent_id or "") for row in step_runs.inside(orch.store, current(orch, lead))
    ]


def git(where: str | Path, *args: str) -> str:
    done = subprocess.run(["git", "-C", str(where), *args], check=True, capture_output=True)
    return done.stdout.decode().strip()


def work(orch: Orchestrator, repo: Path, who: Agent, name: str, text: str = "x\n") -> None:
    """The agent's worktree, as its runner makes it, with one commit."""
    if not Path(who.cwd).exists():
        runner.prepare_workspace(who, orch.project(who.project or ""))
    (Path(who.cwd) / name).write_text(text)
    git(who.cwd, "add", "-A")
    git(who.cwd, "commit", "-qm", name)


def end_of(orch: Orchestrator, who: Agent, status: RunStatus = RunStatus.DONE) -> None:
    [run] = orch.store.active_runs(who.id)
    orch.store.finish_run(run.id, status, error=None if status is RunStatus.DONE else "boom")
    orch.run_ended(run.id, who.id)


def web_md(orch: Orchestrator, lead: str) -> None:
    hand_over(orch, lead, "web.md")


def test_parallel_steps_run_side_by_side_and_join_when_all_are_done(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    lead, api, web = fan_out(orch, project, fanned())

    assert {run.agent_id for run in orch.store.active_runs()} == {api.id, web.id}
    assert api.parent_id == web.parent_id == lead
    assert api.cwd != web.cwd and api.base_ref == web.base_ref == "main"
    text = brief(orch, web.id)
    assert "parallel step `web`" in text and "at the same time as `api`" in text
    assert f"{repo}/.agents/tasks/{lead}/web.md" in text  # the chat's folder, not its own
    assert steps.handover_dir(orch.store, web) == f"{repo}/.agents/tasks/{lead}"
    assert "runs the parallel steps `api`, `web`" in brief(orch, lead)
    role = task_workflow.role_of(orch.store, web, str(repo))
    assert not role.lead
    assert not task_workflow.commits_refused(orch.store, web)

    work(orch, repo, api, "api.py")
    work(orch, repo, web, "web.py")
    web_md(orch, lead)
    end_of(orch, web)
    assert current(orch, lead).step == "both"  # api is still at it
    end_of(orch, api)

    assert current(orch, lead).step == "wrap"
    assert sorted(git(api.cwd, "ls-files").split()) == ["api.py", "web.py"]
    archived = orch.store.archived()
    assert web.id in archived and api.id not in archived  # the chat has one worktree
    [chat] = orch.chat_list(project)
    assert chat["branch"] == api.branch
    text = brief(orch, lead)
    assert "The parallel steps of `both` joined in the task's worktree." in text
    assert "Step `web` handed over" in text


def test_parallel_steps_start_from_and_join_the_chats_worktree(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    lead = start(orch, project, fanned())
    worker = orch.create_agent(project, role="worker", parent_id=lead)
    work(orch, repo, worker, "base.py")
    hand_over(orch, lead)
    end_turn(orch)
    api, web = agents(orch, lead)
    assert api.base_ref == web.base_ref == worker.branch

    work(orch, repo, api, "api.py")
    work(orch, repo, web, "web.py")
    web_md(orch, lead)
    end_turn(orch)

    assert current(orch, lead).step == "wrap"
    assert sorted(git(worker.cwd, "ls-files").split()) == ["api.py", "base.py", "web.py"]
    assert {api.id, web.id} <= set(orch.store.archived())


def test_work_that_conflicts_waits_on_you_and_joins_once_solved(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    lead, api, web = fan_out(orch, project, fanned())
    work(orch, repo, api, "same.py", "a\n")
    work(orch, repo, web, "same.py", "b\n")
    web_md(orch, lead)
    end_turn(orch)

    asked = open_step_decision(orch, lead)
    assert "`web` conflicts with the work before it in same.py" in asked.question
    assert asked.options == [steps.JOIN, steps.STOP]
    assert git(api.cwd, "status", "--porcelain", "-uno") == ""  # the merge was undone

    git(api.cwd, "merge", "-q", "-X", "ours", web.branch or "")
    answer(orch, lead, steps.JOIN)
    assert current(orch, lead).step == "wrap"


def test_a_parallel_step_commits_its_work_and_fails_on_its_own(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    lead, api, web = fan_out(orch, project, fanned())
    work(orch, repo, api, "api.py")
    (Path(api.cwd) / "left.py").write_text("x\n")
    end_of(orch, api)
    [again] = orch.store.active_runs(api.id)
    assert "its work committed or discarded (1 file is not)" in again.prompt

    end_of(orch, web, RunStatus.FAILED)
    end_of(orch, web, RunStatus.FAILED)
    asked = open_step_decision(orch, web.id)  # asked for its own agent
    assert "Step `web` failed twice: boom" in asked.question
    assert state(orch, project, lead) == "waiting"

    orch.answer_decision(asked.id, steps.RETRY)
    [retry] = orch.store.active_runs(web.id)
    assert "Start step `web` again" in retry.prompt


def test_stopping_at_a_parallel_step_stops_those_beside_it(
    orch: Orchestrator, project: str
) -> None:
    lead, api, web = fan_out(orch, project, fanned())
    end_of(orch, web, RunStatus.FAILED)
    end_of(orch, web, RunStatus.FAILED)
    orch.answer_decision(open_step_decision(orch, web.id).id, steps.STOP)

    assert run_of(orch, lead).status == step_runs.STOPPED
    assert orch.store.active_runs() == []
    rows = step_runs.steps_of(orch.store, run_of(orch, lead).id)
    assert {row.status for row in rows[1:]} == {step_runs.STOPPED}


@pytest.fixture
def plain(orch: Orchestrator, tmp_path: Path) -> str:
    """A project of a folder without Git."""
    folder = tmp_path / "sales"
    folder.mkdir()
    (folder / "a.txt").write_text("one\n")
    return orch.add_project(str(folder), "sales", "fake").name


def copied(orch: Orchestrator, who: Agent) -> Path:
    """The agent's copy, as its runner makes it."""
    if not Path(who.cwd).exists():
        folders.make_copy(orch.store, who, orch.project(who.project or ""))
    return Path(who.cwd)


def test_parallel_steps_without_git_start_from_and_join_the_chats_copy(
    orch: Orchestrator, plain: str
) -> None:
    lead = start(orch, plain, fanned())
    (copied(orch, orch.agent(lead)) / "base.py").write_text("x\n")
    hand_over(orch, lead)
    end_turn(orch)
    api, web = agents(orch, lead)
    assert api.owns_copy and web.owns_copy and api.base_ref == web.base_ref == lead
    text = brief(orch, web.id)
    assert "each in a copy of the folder of its own" in text and "not a Git repository" in text

    (copied(orch, api) / "api.py").write_text("x\n")
    (copied(orch, web) / "web.py").write_text("x\n")
    (Path(web.cwd) / "a.txt").write_text("web\n")
    web_md(orch, lead)
    end_turn(orch)  # nothing to commit: done as it is

    assert current(orch, lead).step == "wrap"
    root = Path(orch.agent(lead).cwd)
    assert {"a.txt", "api.py", "base.py", "web.py"} <= {path.name for path in root.iterdir()}
    assert (root / "a.txt").read_text() == "web\n"
    assert not (Path(orch.project(plain).path) / "api.py").exists()  # applied by the owner
    assert {api.id, web.id} <= set(orch.store.archived())


def test_copies_that_conflict_wait_on_you_with_both_sides_marked_in_the_chats(
    orch: Orchestrator, plain: str
) -> None:
    lead = start(orch, plain, fanned())
    copied(orch, orch.agent(lead))
    hand_over(orch, lead)
    end_turn(orch)
    api, web = agents(orch, lead)
    (copied(orch, api) / "a.txt").write_text("api\n")
    (copied(orch, web) / "a.txt").write_text("web\n")
    web_md(orch, lead)
    end_turn(orch)

    asked = open_step_decision(orch, lead)
    assert "`web` conflicts with the work before it in a.txt" in asked.question
    root = Path(orch.agent(lead).cwd)
    assert "<<<<<<<" in (root / "a.txt").read_text()

    (root / "a.txt").write_text("both\n")
    answer(orch, lead, steps.JOIN)
    assert current(orch, lead).step == "wrap"
    assert (root / "a.txt").read_text() == "both\n"


FIRST = flow(
    "first",
    {"id": "both", "parallel": {"steps": [agent("api"), agent("web")]}},
    agent("wrap"),
    team=SHARED,
)


def test_a_workflow_can_start_with_parallel_steps(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    lead = start(orch, project, FIRST)

    api, web = agents(orch, lead)
    assert {run.agent_id for run in orch.store.active_runs()} == {api.id, web.id}
    [first] = orch.store.runs_of(lead)  # the first message, which started no turn
    assert first.status is RunStatus.DONE and first.started_at is None
    said = [entry.text for entry in record.entries(orch.store, lead)[0]]
    assert said == ["Build the login page"]
    [turn] = orch.store.active_runs(api.id)
    assert turn.prompt.startswith("Step `api` (in parallel")
    assert "> Build the login page" in brief(orch, api.id)

    work(orch, repo, api, "api.py")
    work(orch, repo, web, "web.py")
    end_turn(orch)

    assert current(orch, lead).step == "wrap"
    assert queued(orch).agent_id == lead
    files = git(api.cwd, "ls-files").split()  # before the chat had one: the first step's
    assert sorted(files) == ["api.py", "web.py"]


def test_a_workflow_without_git_can_start_with_parallel_steps(
    orch: Orchestrator, plain: str
) -> None:
    lead = start(orch, plain, FIRST)

    root = Path(orch.agent(lead).cwd)
    assert (root / "a.txt").is_file()  # the chat's copy, made for the steps to start from
    assert any("Working on a copy" in note for note in notes(orch, lead))
    api, web = agents(orch, lead)
    (copied(orch, api) / "api.py").write_text("x\n")
    assert (Path(api.cwd) / "a.txt").is_file()
    end_turn(orch)

    assert current(orch, lead).step == "wrap"
    assert (root / "api.py").is_file()


def idle_for_days(orch: Orchestrator) -> None:
    """Every agent idle since long ago, its results received by its parent."""
    with orch.store.connection() as conn:
        conn.execute("UPDATE agents SET created_at = '2026-01-01T00:00:00+00:00'")
        conn.execute(
            "UPDATE runs SET created_at = '2026-01-01T00:00:00+00:00',"
            " started_at = NULL, ended_at = '2026-01-01T00:00:00+00:00'"
        )
        done = conn.execute("SELECT r.id, a.parent_id FROM runs r JOIN agents a ON a.id = agent_id")
        received = [(row["parent_id"], row["id"]) for row in done if row["parent_id"]]
    for parent, run in received:
        orch.store.claim(parent, [run])


def test_the_agents_of_a_waiting_parallel_block_are_not_archived_by_themselves(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(archive, "AUTO_ARCHIVE_BUDGET", 600.0)  # a loaded machine
    lead = start(orch, project, fanned("first", until=GOOD))
    host = orch.create_agent(project, role="worker", parent_id=lead)
    runner.prepare_workspace(host, orch.project(project))
    hand_over(orch, lead)
    end_turn(orch)
    team = agents(orch, lead)
    for who in team:
        runner.prepare_workspace(who, orch.project(project))
        orch.give_step_result(who.id, "bad")
        end_of(orch, who)
    asked = open_step_decision(orch, lead)  # none passed: the block waits on you
    assert current(orch, lead).status == step_runs.WAITING
    idle_for_days(orch)
    everyone = {host.id, *(who.id for who in team)}

    assert orch.auto_archive() == []
    kept = orch.archive_safe(project)
    assert kept["archived"] == [] and set(kept["kept"]) == everyone
    assert set(kept["kept"].values()) == {"the parallel steps it belongs to have not ended"}

    orch.answer_decision(asked.id, steps.STOP)
    idle_for_days(orch)
    assert set(orch.auto_archive()) == everyone


GOOD = {"step": "web", "result": "good"}


def test_the_first_step_that_passes_is_taken_and_the_others_stop(
    orch: Orchestrator, project: str, repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead, api, web = fan_out(orch, project, fanned("first", until=GOOD))
    assert mcp_server.STEP_TOOL not in mcp_server.removed_tools(web.id)
    assert "spawn_agent" in mcp_server.removed_tools(web.id)
    work(orch, repo, web, "web.py")
    orch.give_step_result(web.id, "good")
    end_of(orch, web)

    assert orch.store.active_runs(api.id) == []
    assert current(orch, lead).step == "wrap"
    assert "the work of `web` was taken" in brief(orch, lead)
    [chat] = orch.chat_list(project)
    assert chat["branch"] == web.branch
    assert api.id in orch.store.archived()


def test_when_no_parallel_step_passes_the_chat_waits_and_retry_starts_them_anew(
    orch: Orchestrator,
    project: str,
    checks: list[int],
    repo: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    data = fanned("first", until={"command": "test -f good.py"})
    lead, api, web = fan_out(orch, project, data)
    for who in (api, web):
        work(orch, repo, who, f"{who.name}.py")
        orch.give_step_result(who.id, "bad")
        end_of(orch, who)
    for check in sorted(set(checks)):
        step_check.main(check)

    asked = open_step_decision(orch, lead)
    assert "None of the parallel steps of `both` passed: `api`: `test -f good.py`" in asked.question
    crash_after_answer(orch, lead, steps.RETRY)
    monkeypatch.setattr(steps, "GRACE_SECONDS", 0)
    steps.resume(orch.store, orch._launch)

    new = agents(orch, lead)
    assert not {each.id for each in new} & {api.id, web.id}
    assert [each.base_ref for each in new] == ["main", "main"]  # not from the failed try
    work(orch, repo, new[1], "good.py")  # the command runs in each step's own worktree
    for who in new:
        orch.give_step_result(who.id, "good")
    end_of(orch, new[1])
    step_check.main(checks[-1])
    assert current(orch, lead).step == "wrap"


def test_a_loop_runs_a_parallel_block_again_with_new_agents(
    orch: Orchestrator, project: str, checks: list[int], repo: Path
) -> None:
    data = fanned()
    data["steps"][1]["loop"] = {"until": {"command": "test -f done.py"}, "max_rounds": 2}
    lead, api, web = fan_out(orch, project, data)
    work(orch, repo, api, "api.py")
    work(orch, repo, web, "web.py")
    web_md(orch, lead)
    end_turn(orch)
    step_check.main(checks[-1])

    first, second = agents(orch, lead)
    assert first.id != api.id
    assert first.base_ref == api.branch  # from the joined work
    assert "round 2 of the loop at step `both`" in brief(orch, second.id)
    work(orch, repo, first, "done.py")
    work(orch, repo, second, "more.py")
    end_turn(orch)
    step_check.main(checks[-1])
    assert current(orch, lead).step == "wrap"


def test_two_steps_that_end_at_once_join_once_and_their_loop_is_still_checked(
    orch: Orchestrator,
    project: str,
    checks: list[int],
    repo: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    data = fanned()
    data["steps"][1]["loop"] = {"until": {"command": "true"}, "max_rounds": 2}
    lead, api, web = fan_out(orch, project, data)
    work(orch, repo, api, "api.py")
    work(orch, repo, web, "web.py")
    web_md(orch, lead)
    late = current(orch, lead)  # as the other runner read it, before this one joined
    claims: list[bool] = []
    finish = step_runs.finish

    def interleaved(store: Any, step: step_runs.StepRun, session: str | None = None) -> bool:
        if step.step == "both":
            claims.append(step_runs.claim_work(store, late, 1))
        done = finish(store, step, session)
        if step.step == "both":
            claims.append(step_runs.claim_work(store, late, 1))
        return done

    monkeypatch.setattr(step_runs, "finish", interleaved)
    end_turn(orch)

    assert claims == [False, False]
    assert checks == [late.id]


# -- what a chat refuses ----------------------------------------------------------------------


@pytest.mark.parametrize(
    ("data", "why"),
    [
        (flow("bad", {"id": "ok", "gate": {"ask": "Go?"}}, BUILD), "starts with 'ok'"),
        ({**fanned(), "team": {}}, r"needs `team: \{worktrees: shared\}`: parallel steps"),
        ({**looped("checks_pass"), "team": {}}, "its rules are checked in the chat's one"),
        (
            flow(
                "bad",
                BUILD,
                {"id": "route", "branch": {"cases": [{"when": "checks_pass", "go_to": "end"}]}},
                agent("docs"),
                team=SHARED,
            ),
            "a command or checks_pass in a branch .* cannot run yet",
        ),
        (
            flow(
                "bad",
                SPEC,
                {
                    **fanned()["steps"][1],
                    "loop": {"until": {"command": "true"}, "max_rounds": 2, "fresh_context": False},
                },
                team=SHARED,
            ),
            "leave fresh_context out",
        ),
    ],
)
def test_a_chat_refuses_what_it_could_not_finish(
    orch: Orchestrator, project: str, data: dict[str, Any], why: str
) -> None:
    with pytest.raises(OrchestratorError, match=why):
        start(orch, project, data)


@pytest.mark.parametrize(
    "case",
    [{"step": "review", "result": "approved"}, "no_new_dependencies"],
    ids=["a result", "a rule"],
)
def test_a_chat_starts_on_the_case_the_editor_gives_a_branch(
    orch: Orchestrator, project: str, case: Any
) -> None:
    # What graph.ts's defaultCase gives a new case: the step before's first result, else a rule.
    review = agent("review", results=["approved", "changes_needed"])
    branch = {"id": "route", "branch": {"cases": [{"when": case, "go_to": "end"}]}}
    data = flow("routed", BUILD, review, branch, agent("docs"), team=SHARED)
    assert orch.workflow_check(data=data)["refused"] is None
    assert run_of(orch, start(orch, project, data)) is not None


def test_a_condition_without_wait_first_is_a_mistake() -> None:
    mistake = steps.workflows.check(fanned(until={"command": "true"}), "fanned")
    assert mistake is not None and mistake[0] == "steps.1.parallel.until"


def test_rules_on_the_diff_need_git() -> None:
    workflow = steps.workflows.from_data(looped([APPROVED, "no_new_dependencies"]))
    assert steps.unsupported(workflow) is None
    why = steps.unsupported(workflow, with_git=False) or ""
    assert "has rules on the diff (step 'review'), which need Git" in why
    commands = steps.workflows.from_data(looped([APPROVED, "checks_pass"]))
    assert steps.unsupported(commands, with_git=False) is None
