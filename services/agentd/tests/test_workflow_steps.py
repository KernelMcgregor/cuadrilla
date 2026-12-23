"""Workflows with steps: the format of `steps` and `end`, the checks across steps, a file
without steps as one step, and the project's `base` and `checks` (docs/workflows.md)."""

from __future__ import annotations

import json
import subprocess
import time
from pathlib import Path
from typing import Any

import jsonschema
import pytest
import yaml
from typer.testing import CliRunner

from agentd import cli, step_runs, task_workflow, workflows
from agentd.errors import OrchestratorError
from agentd.service import Orchestrator

STEPS: dict[str, Any] = {
    "name": "mine",
    "description": "A spec you approve, a builder, and an approver.",
    "steps": [
        {"id": "spec", "agent": {"role": "spec-writer"}, "output": "spec.md"},
        {"id": "approve-spec", "gate": {"show": "spec.md", "ask": "Approve the spec?"}},
        {
            "id": "build",
            "agent": {
                "role": "builder",
                "sub_agents": {"from": "roles_and_own", "roles": ["frontend"], "max_at_once": 4},
            },
            "caps": {"turns": 40, "minutes": 120, "cost_usd": 5},
        },
        {
            "id": "approve",
            "agent": {"role": "approver", "read_only": True},
            "results": ["approved", "changes_needed"],
            "loop": {
                "back_to": "build",
                "until": {"step": "approve", "result": "approved"},
                "max_rounds": 2,
            },
        },
    ],
    "end": {
        "action": "merge",
        "when": ["checks_pass", {"max_changed_lines": 400}, "no_new_dependencies"],
        "otherwise": "ask",
    },
}

PARALLEL = {
    "id": "try",
    "parallel": {
        "steps": [
            {"id": "one", "agent": {"instructions": "Try it one way."}},
            {"id": "two", "agent": {"instructions": "Try it another way.", "program": "codex"}},
        ],
        "wait": "first",
        "until": {"command": "make test"},
    },
}

BRANCH = {
    "id": "route",
    "branch": {
        "cases": [{"when": {"step": "approve", "result": "approved"}, "go_to": "end"}],
        "otherwise": "fix",
    },
}

FIX = {"id": "fix", "agent": {"role": "builder"}}


def steps(*extra: dict[str, Any], **changes: Any) -> dict[str, Any]:
    """STEPS with `extra` steps after its own, and top-level `changes` (... removes one)."""
    data = json.loads(json.dumps(STEPS))
    data["steps"].extend(json.loads(json.dumps(extra)))
    for key, value in changes.items():
        if value is ...:
            del data[key]
        else:
            data[key] = value
    return data


def write(folder: Path, data: dict[str, Any], name: str = "mine") -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{name}.yaml"
    path.write_text(yaml.safe_dump(data, sort_keys=False))
    return path


def error_of(tmp_path: Path, data: dict[str, Any]) -> str:
    with pytest.raises(workflows.WorkflowError) as info:
        workflows.load(write(tmp_path, data))
    return str(info.value).removeprefix(f"{tmp_path / 'mine.yaml'}: ")


# -- the format ---------------------------------------------------------------


def test_a_file_with_steps_loads_them_and_its_end(tmp_path: Path) -> None:
    workflow = workflows.load(write(tmp_path, steps(PARALLEL, BRANCH, FIX)))

    assert workflow.stepped
    assert [step["id"] for step in workflow.steps] == [
        "spec", "approve-spec", "build", "approve", "try", "route", "fix",
    ]  # fmt: skip
    assert workflow.end["action"] == "merge"
    assert workflow.roles == {}


def test_a_file_with_steps_validates_against_the_schema() -> None:
    schema = json.loads(workflows.schema_path().read_text())

    jsonschema.Draft202012Validator.check_schema(schema)
    jsonschema.validate(steps(PARALLEL, BRANCH, FIX), schema)


def test_with_steps_roles_only_tune_models_and_need_no_lead(tmp_path: Path) -> None:
    data = steps(roles={"builder": {"model": "opus", "effort": "high"}, "approver": {}})

    workflow = workflows.load(write(tmp_path, data))

    assert workflow.roles["builder"]["model"] == "opus"


def test_the_smallest_file_with_steps(tmp_path: Path) -> None:
    data = {
        "name": "mine",
        "description": "One agent, then a report.",
        "steps": [{"id": "do", "agent": {"instructions": "Answer the question in report.md."}}],
        "end": {"action": "report"},
    }

    assert workflows.load(write(tmp_path, data)).end == {"action": "report"}


def test_dump_puts_steps_and_end_after_the_roles() -> None:
    text = workflows.dump({"end": {"action": "none"}, **steps(end=...), "roles": {"x": {}}})

    keys = [line.split(":")[0] for line in text.splitlines() if line[:1].isalpha()]
    assert keys == ["name", "description", "roles", "steps", "end"]


# -- a file without steps -----------------------------------------------------


def test_a_file_without_steps_is_one_step_for_its_lead(tmp_path: Path) -> None:
    data = {"name": "mine", "description": "Lead only.", "roles": {"lead": {"model": "opus"}}}

    workflow = workflows.load(write(tmp_path, data))

    assert not workflow.stepped
    assert workflow.steps == [{"id": "lead", "agent": {"role": "lead"}}]
    assert workflow.end == {"action": "pull_request"}


def test_a_file_without_steps_and_without_a_pull_request_ends_in_a_report(tmp_path: Path) -> None:
    data = {
        "name": "mine",
        "description": "Lead only.",
        "roles": {"lead": {}},
        "finish": {"pr": False},
    }

    assert workflows.load(write(tmp_path, data)).end == {"action": "report"}


def test_a_file_without_steps_still_needs_roles_and_a_lead(tmp_path: Path) -> None:
    data = {"name": "mine", "description": "Nothing."}

    assert error_of(tmp_path, data) == "'roles' is a required property"
    assert "needs a lead role" in error_of(tmp_path, {**data, "roles": {"worker": {}}})


def test_a_file_without_steps_has_no_end(tmp_path: Path) -> None:
    data = {
        "name": "mine",
        "description": "Lead only.",
        "roles": {"lead": {}},
        "end": {"action": "merge"},
    }

    assert error_of(tmp_path, data).startswith("end: a workflow without steps ends as its finish")


# -- mistakes -----------------------------------------------------------------


def agent(step_id: str, **fields: Any) -> dict[str, Any]:
    return {"id": step_id, "agent": {"role": "builder", **fields}}


@pytest.mark.parametrize(
    ("data", "expected"),
    [
        (steps(end=...), "'end' is a required property"),
        (steps({"id": "odd"}), "steps.4: a step is one of agent, gate, parallel or branch"),
        (
            steps({"id": "odd", "agent": {"role": "x"}, "gate": {"ask": "?"}}),
            "steps.4: a step is one of agent, gate, parallel or branch, not agent and gate",
        ),
        (steps(agent("spec")), "steps.4.id: 'spec' is the id of another step"),
        (steps(agent("end")), "steps.4.id: 'end' is the end's; give the step another id"),
        (steps({"id": "x", "agent": {}}), "steps.4.agent: give a role, instructions or both"),
        (steps(agent("x", model="gpt-9")), "steps.4.agent.model: unknown model 'gpt-9'"),
        (steps(agent("x", effort="huge")), "steps.4.agent.effort: 'huge' is not one of"),
        (
            steps(
                {**agent("x"), "loop": {"back_to": "y", "until": "checks_pass", "max_rounds": 2}}
            ),
            "steps.4.loop.back_to: 'y' is not this step or an earlier one",
        ),
        (
            steps({**agent("x"), "loop": {"until": "checks_pass"}}),
            "steps.4.loop: 'max_rounds' is a required property",
        ),
        (
            steps({**agent("x"), "loop": {"until": "tests_pass", "max_rounds": 2}}),
            "steps.4.loop.until: must be a rule (checks_pass",
        ),
        (
            steps(
                {
                    **agent("x"),
                    "loop": {"until": {"step": "later", "result": "ok"}, "max_rounds": 2},
                },
                {**agent("later"), "results": ["ok"]},
            ),
            "steps.4.loop.until: step 'later' is not this step or an earlier one",
        ),
        (
            steps(
                {
                    **agent("x"),
                    "loop": {"until": {"step": "approve", "result": "ok"}, "max_rounds": 2},
                }
            ),
            "steps.4.loop.until: step 'approve' gives approved or changes_needed, not 'ok'",
        ),
        (
            steps(
                {**agent("x"), "loop": {"until": {"step": "spec", "result": "ok"}, "max_rounds": 2}}
            ),
            "steps.4.loop.until: step 'spec' gives no results",
        ),
        (
            steps({"id": "try", "parallel": {"steps": [agent("a"), agent("b")], "wait": "first"}}),
            "steps.4.parallel: 'until' is a required property",
        ),
        (
            steps(
                {
                    "id": "try",
                    "parallel": {
                        "steps": [
                            agent("a"),
                            {**agent("b"), "loop": {"until": "checks_pass", "max_rounds": 2}},
                        ]
                    },
                }
            ),
            "steps.4.parallel.steps.1.loop: a loop goes on the whole parallel block, not inside it",
        ),
        (
            steps(
                {
                    "id": "try",
                    "parallel": {"steps": [{"id": "a", "gate": {"ask": "?"}}, agent("b")]},
                }
            ),
            "steps.4.parallel.steps.0: unknown field 'gate'",
        ),
        (
            steps({"id": "go", "branch": {"cases": [{"when": "checks_pass", "go_to": "build"}]}}),
            "steps.4.branch.cases.0.go_to: 'build' is not a later step; a branch only goes forward",
        ),
        (
            steps({"id": "go", "branch": {"cases": [{"when": "checks_pass", "go_to": "go"}]}}),
            "steps.4.branch.cases.0.go_to: 'go' is not a later step",
        ),
        (
            steps(
                {
                    "id": "go",
                    "branch": {
                        "cases": [{"when": "checks_pass", "go_to": "end"}],
                        "otherwise": "nope",
                    },
                }
            ),
            "steps.4.branch.otherwise: 'nope' is not a later step",
        ),
        (
            steps(
                {
                    "id": "go",
                    "branch": {
                        "cases": [{"when": {"step": "fix", "result": "ok"}, "go_to": "end"}]
                    },
                },
                {**agent("fix"), "results": ["ok"]},
            ),
            "steps.4.branch.cases.0.when: step 'fix' has not run yet",
        ),
        (
            steps({"id": "g", "gate": {"timeout": {"minutes": 5, "then": "approve"}}}),
            "steps.4.gate: give what to show, a question or both",
        ),
        (
            steps({"id": "g", "gate": {"show": "../secret"}}),
            "steps.4.gate.show: '../secret' does not match",
        ),
        (
            steps({"id": "g", "gate": {"show": "/etc/passwd"}}),
            "steps.4.gate.show: '/etc/passwd' does not match",
        ),
        (
            steps(agent("x", sub_agents={"from": "roles"})),
            "steps.4.agent.sub_agents: name the roles it may start",
        ),
        (
            steps(agent("x", sub_agents={"from": "own", "roles": ["a"]})),
            "steps.4.agent.sub_agents.roles: from own starts no saved roles",
        ),
        (steps(end={"action": "deploy"}), "end.action: 'deploy' is not one of"),
        (
            steps(end={"action": "merge", "when": {"step": "nope", "result": "ok"}}),
            "end.when: no step 'nope'",
        ),
        (steps(gates={"plan": True}), "gates.plan: a workflow with steps says this with its steps"),
        (steps(gates={"pr": True}), "gates.pr: a workflow with steps says this with its steps"),
        (
            steps(review={"target": "diff"}),
            "review: a workflow with steps says this with its steps",
        ),
        (steps(finish={"pr": False}), "finish.pr: a workflow with steps says this with its end"),
        (steps(steps=[]), "steps: [] should be non-empty"),
    ],
)
def test_each_mistake_in_the_steps_fails_with_a_clear_message(
    tmp_path: Path, data: dict[str, Any], expected: str
) -> None:
    assert error_of(tmp_path, data).startswith(expected)


def test_what_stays_with_steps_is_accepted(tmp_path: Path) -> None:
    data = steps(
        team={"max_subagents": 3},
        messaging={"scope": "task"},
        gates={"questions": "assume"},
        finish={"commits": "workers", "curator": False},
    )

    workflow = workflows.load(write(tmp_path, data))

    assert (workflow.team, workflow.gates) == ({"max_subagents": 3}, {"questions": "assume"})


def test_check_names_the_field_of_a_step_mistake() -> None:
    assert workflows.check(steps(agent("spec")), "mine") == (
        "steps.4.id",
        "'spec' is the id of another step",
    )


# -- only a new chat runs steps, and only what the runner has -----------------


def test_a_lead_that_is_no_chat_refuses_a_workflow_with_steps(
    orch: Orchestrator, project: str
) -> None:
    repo = Path(orch.project(project).path)
    write(repo / ".agents" / "workflows", steps())

    with pytest.raises(OrchestratorError, match="'mine' has steps, which only a new chat runs"):
        orch.create_agent(project, role="lead", worktree=False, workflow="mine")

    assert orch.store.list_agents(project) == []


TEAM = {"lead": {"model": "opus"}, "approver": {"model": "sonnet"}}


def test_a_lead_that_is_no_chat_runs_a_workflow_with_steps_and_a_lead_as_one_team(
    orch: Orchestrator, project: str
) -> None:
    repo = Path(orch.project(project).path)
    write(repo / ".agents" / "workflows", steps(roles=TEAM, team={"max_subagents": 3}))

    lead = orch.create_agent(project, role="lead", worktree=False, workflow="mine")

    assert lead.workflow == "mine"
    team = task_workflow.of_lead(orch.store, lead, str(repo))
    assert not team.stepped and team.roles == TEAM
    # A gate follows its first step: the plan gate; its end merges: a pull request, asked for.
    assert team.gates == {"plan": True, "pr": True}
    assert team.finish == {"pr": True}
    assert team.review == {"reviewer": "approver", "target": "diff"}
    assert team.team == {"max_subagents": 3}


def test_the_team_view_follows_the_steps(tmp_path: Path) -> None:
    plain = steps(roles=TEAM)
    plain["steps"] = [plain["steps"][0], plain["steps"][2]]  # no gate, no judge
    plain["end"] = {"action": "report"}
    team = workflows.as_team(workflows.from_data(plain))
    assert team is not None
    assert team.gates == {"plan": False, "pr": False} and team.finish == {"pr": False}
    assert team.review == {"target": "none"}
    assert team.end == {"action": "report"}

    apart = steps(PARALLEL, roles={**TEAM, "frontend": {}}, team={"worktrees": "shared"})
    apart["steps"][2]["agent"]["sub_agents"]["worktrees"] = "separate"
    apart["steps"][3]["agent"]["role"] = "frontend"  # the judge works in the step apart
    team = workflows.as_team(workflows.from_data(apart))
    assert team is not None and team.team == {"worktrees": "separate"}
    assert team.review == {"reviewer": "frontend", "target": "slices"}

    assert workflows.as_team(workflows.from_data(steps())) is None  # no lead role

    # The gate after the first agent step is the plan's, whatever comes before that step.
    late = steps(roles=TEAM)
    late["steps"].insert(0, {"id": "ready", "gate": {"ask": "Ready?"}})
    team = workflows.as_team(workflows.from_data(late))
    assert team is not None and team.gates["plan"] is True
    late["steps"].pop(2)  # the plan's gate
    team = workflows.as_team(workflows.from_data(late))
    assert team is not None and team.gates["plan"] is False


def test_a_project_lead_takes_the_team_of_a_repo_default_with_steps(
    orch: Orchestrator, project: str
) -> None:
    repo = Path(orch.project(project).path)
    write(repo / ".agents" / "workflows", steps(roles=TEAM))
    (repo / ".agents" / "config.yaml").write_text("workflow: mine\n")

    lead = orch.lead(project)

    assert lead.workflow == "mine"
    sub = orch.create_agent(project, role="lead", parent_id=lead.id, worktree=False)
    assert sub.workflow == "default"  # a task's workflow with steps is not passed on


def test_a_chat_refuses_a_workflow_with_a_block_the_runner_does_not_have_yet(
    orch: Orchestrator, project: str
) -> None:
    repo = Path(orch.project(project).path)
    reading = json.loads(json.dumps(PARALLEL))
    reading["parallel"]["steps"][0]["agent"]["read_only"] = True
    write(repo / ".agents" / "workflows", steps(reading))

    with pytest.raises(
        OrchestratorError,
        match=r"'mine' has a read-only step or owned paths in a parallel step \('one'\), which a"
        " chat cannot run yet",
    ):
        orch.start_chat(project, "Build it", workflow="mine")

    assert orch.store.list_agents(project) == []


def test_a_chat_runs_its_steps_to_the_end_through_its_runners(
    orch: Orchestrator, project: str
) -> None:
    repo = Path(orch.project(project).path)
    plain = {
        "name": "plain",
        "description": "Three steps, one after the other.",
        "steps": [
            {"id": "one", "agent": {"instructions": "Say one."}},
            {"id": "two", "agent": {"instructions": "Say two."}},
            {"id": "three", "agent": {"instructions": "Say three."}},
        ],
        "end": {"action": "none"},
    }
    write(repo / ".agents" / "workflows", plain, "plain")

    lead = orch.start_chat(project, "Say hello", workflow="plain")["chat"]["id"]

    deadline = time.monotonic() + 60
    while (run := step_runs.latest(orch.store, lead)) and run.status == step_runs.RUNNING:
        assert time.monotonic() < deadline, step_runs.steps_of(orch.store, run.id)
        time.sleep(0.2)
    assert run is not None and run.status == step_runs.DONE
    rows = step_runs.steps_of(orch.store, run.id)
    assert [(row.step, row.status) for row in rows] == [
        ("one", "done"), ("two", "done"), ("three", "done"),
    ]  # fmt: skip
    idle, _ = orch.wait([lead], timeout=30)
    assert idle
    prompts = [r.prompt for r in orch.store.runs_of(lead)]
    assert prompts[0] == "Say hello"
    assert [p.split(" (")[0] for p in prompts[1:]] == ["Step `two`", "Step `three`"]


def test_a_chat_runs_a_gate_parallel_steps_and_a_loop_through_its_runners(
    orch: Orchestrator, project: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for who in ("AUTHOR", "COMMITTER"):
        monkeypatch.setenv(f"GIT_{who}_NAME", "t")
        monkeypatch.setenv(f"GIT_{who}_EMAIL", "t@example.com")
    repo = Path(orch.project(project).path)
    (repo / ".gitignore").write_text(".fake-*\n")  # what the fake provider leaves behind
    subprocess.run(["git", "-C", str(repo), "add", ".gitignore"], check=True)
    subprocess.run(["git", "-C", str(repo), "commit", "-qm", "ignore"], check=True)
    seen = tmp_path / "seen"  # the command fails in the first round only
    blocks = {
        "name": "blocks",
        "description": "Every block a chat runs.",
        "team": {"worktrees": "shared"},
        "steps": [
            {"id": "one", "agent": {"instructions": "Say one."}},
            {"id": "ok", "gate": {"ask": "Go on?"}},
            {
                "id": "both",
                "parallel": {
                    "steps": [
                        {"id": "left", "agent": {"instructions": "Say left."}},
                        {"id": "right", "agent": {"instructions": "Say right."}},
                    ]
                },
                "loop": {
                    "until": {"command": f"test -f {seen} || {{ touch {seen}; exit 3; }}"},
                    "max_rounds": 2,
                },
            },
            {"id": "end-it", "agent": {"instructions": "Say done."}},
        ],
        "end": {"action": "none"},
    }
    write(repo / ".agents" / "workflows", blocks, "blocks")
    lead = orch.start_chat(project, "Say hello", workflow="blocks")["chat"]["id"]

    def until(status: str, step: str) -> None:
        deadline = time.monotonic() + 90
        while True:
            run = step_runs.latest(orch.store, lead)
            assert run is not None
            row = step_runs.current(orch.store, run.id)
            if row and row.status == status and row.step == step:
                return
            rows = step_runs.steps_of(orch.store, run.id)
            assert time.monotonic() < deadline, [(r.step, r.status, r.why) for r in rows]
            time.sleep(0.2)

    until(step_runs.WAITING, "ok")
    [asked] = orch.list_decisions()
    orch.answer_decision(asked["id"], "Approve")
    until(step_runs.DONE, "end-it")

    run = step_runs.latest(orch.store, lead)
    assert run is not None
    rows = step_runs.steps_of(orch.store, run.id)
    assert [(row.step, row.status) for row in rows] == [
        (step, "done")
        for step in ("one", "ok", "both", "left", "right", "both", "left", "right", "end-it")
    ]
    assert [row.outcome for row in rows if row.step == "both"] == ["failed", "passed"]
    orch.wait([lead], timeout=30)


def test_workflow_show_prints_the_steps_and_the_end(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    write(repo / ".agents" / "workflows", steps(PARALLEL, BRANCH, FIX))

    result = CliRunner().invoke(cli.app, ["workflow", "show", "mine", "-p", project])

    assert result.exit_code == 0, result.output
    lines = result.output.splitlines()
    assert "steps:" in lines
    assert "  spec           agent spec-writer -> spec.md" in lines
    assert '  approve-spec   gate show spec.md, ask "Approve the spec?"' in lines
    assert "  approve        agent approver, results approved|changes_needed, loop to build" in (
        lines
    )
    assert "  try            parallel one, two (first)" in lines
    assert "  route          branch to end, otherwise fix" in lines
    assert "end: merge when checks_pass, max_changed_lines=400, no_new_dependencies" in lines
    assert "roles:" not in lines


# -- the project's base and checks --------------------------------------------


def config_file(tmp_path: Path, text: str) -> Path:
    path = tmp_path / ".agents" / "config.yaml"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return path


def test_the_project_names_its_base_branch_and_checks(tmp_path: Path) -> None:
    config_file(
        tmp_path, "workflow: mine\nbase: develop\nchecks: [pnpm test, pnpm lint]\nother: kept\n"
    )

    found = workflows.repo_settings(tmp_path)

    assert (found.workflow, found.base, found.checks) == (
        "mine",
        "develop",
        ["pnpm test", "pnpm lint"],
    )


def test_without_a_config_file_there_is_no_base_and_no_check(tmp_path: Path) -> None:
    found = workflows.repo_settings(tmp_path)

    assert (found.workflow, found.base, found.checks) == (None, None, [])


@pytest.mark.parametrize(
    ("text", "message"),
    [
        ("base: [main]\n", "base: must be a branch's name"),
        ("base: 'two words'\n", "base: must be a branch's name"),
        ("checks: pnpm test\n", "checks: must be a list of commands"),
        ("checks: [pnpm test, '']\n", "checks: must be a list of commands"),
        ("checks: [1]\n", "checks: must be a list of commands"),
    ],
)
def test_a_broken_base_or_check_names_the_file(tmp_path: Path, text: str, message: str) -> None:
    path = config_file(tmp_path, text)

    with pytest.raises(workflows.WorkflowError, match=message) as raised:
        workflows.repo_settings(tmp_path)
    assert str(raised.value).startswith(f"{path}: ")


def test_a_broken_check_does_not_stop_the_repo_default(tmp_path: Path) -> None:
    config_file(tmp_path, "workflow: mine\nchecks: pnpm test\n")

    assert workflows.repo_default(tmp_path) == "mine"


def test_repo_settings_reads_a_given_text_too() -> None:
    # A run reads the config as committed on the default branch (ADR 0016), so it passes text.
    found = workflows.parse_repo_settings("checks: [make test]\n", "main:.agents/config.yaml")

    assert found.checks == ["make test"]
    with pytest.raises(workflows.WorkflowError, match=r"^main:\.agents/config\.yaml: checks:"):
        workflows.parse_repo_settings("checks: 3\n", "main:.agents/config.yaml")
