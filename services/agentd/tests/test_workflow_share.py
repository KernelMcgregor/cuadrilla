"""Copying workflows with their roles, and importing files: ours, Archon's (archon.py) and
Claude Code subagents (core/workflow_share.py), through the facade and the command."""

from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

import pytest
import yaml
from starlette.testclient import TestClient
from typer.testing import CliRunner

from agentd import archon, cli, config, roles, workflows
from agentd.core import steps
from agentd.service import Orchestrator, OrchestratorError
from agentd.web.app import app

BUILD = """\
# How we build here.
name: build-it
description: Build, then check.
team: {worktrees: shared}
roles:
  worker: {model: sonnet}
steps:
  - id: build  # the lead's
    agent: {role: lead, sub_agents: {from: roles, roles: [backend, auditor]}}
  - id: check
    agent: {role: reviewer}
end: {action: none}
"""
BACKEND = "---\nname: backend\ndescription: Backend work\nmodel: sonnet\n---\n# Kept as it is.\n"
AUDITOR = """\
---
name: auditor
description: Audits a change
model: opus
tools: Read, Grep, Bash(git *), mcp__docs__search
permissionMode: plan
hooks: {}
---
Audit the change.
"""


@pytest.fixture
def two(orch: Orchestrator, tmp_path: Path) -> tuple[Path, Path]:
    """Two projects, `one` with a workflow and the roles it names."""
    one, other = tmp_path / "one", tmp_path / "other"
    for path in (one, other):
        path.mkdir()
        subprocess.run(["git", "init", "-q", "-b", "main", str(path)], check=True)
        orch.add_project(str(path), path.name, "fake")
    put(one / ".agents" / "workflows" / "build-it.yaml", BUILD)
    put(one / ".agents" / "roles" / "backend.md", BACKEND)
    put(one / ".claude" / "agents" / "auditor.md", AUDITOR)
    return one, other


def put(path: Path, text: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return path


# copying


def test_copy_takes_the_workflow_and_its_role_files(
    orch: Orchestrator, two: tuple[Path, Path]
) -> None:
    _, other = two
    copied = orch.workflow_copy("build-it", "one", "other")
    folder = other / ".agents"
    assert (folder / "workflows" / "build-it.yaml").read_text() == BUILD
    assert (folder / "roles" / "backend.md").read_text() == BACKEND
    auditor = roles.load("auditor", other)
    assert (auditor.provider, auditor.model, auditor.prompt) == (
        "claude",
        "opus",
        "Audit the change.",
    )
    assert auditor.loadout["tools"] == "Read, Grep"
    # The packaged roles (lead, worker, reviewer) are everywhere.
    assert len(copied["files"]) == 3
    assert copied["notes"] == []
    steps.check(workflows.find("build-it", other), str(other))


def test_copy_keeps_what_is_there_unless_told(orch: Orchestrator, two: tuple[Path, Path]) -> None:
    _, other = two
    theirs = put(other / ".orch" / "roles" / "backend.md", "---\ndescription: Ours\n---\nOurs.\n")
    put(other / ".agents" / "roles" / "reviewer.md", BACKEND.replace("backend", "reviewer"))
    notes = orch.workflow_copy("build-it", "one", "other")["notes"]
    assert any("'backend': kept the one in" in note for note in notes)
    assert any("'reviewer': the one in" in note for note in notes)
    assert not (other / ".agents" / "roles" / "backend.md").exists()
    with pytest.raises(OrchestratorError, match="already in"):
        orch.workflow_copy("build-it", "one", "other")
    orch.workflow_copy("build-it", "one", "other", replace=True)
    assert roles.load("backend", other).prompt == "# Kept as it is."
    assert theirs.read_text().endswith("Ours.\n")


def test_copy_under_another_name_keeps_the_comments(
    orch: Orchestrator, two: tuple[Path, Path]
) -> None:
    orch.workflow_copy("build-it", "one", "one", "build-two")
    text = (two[0] / ".agents" / "workflows" / "build-two.yaml").read_text()
    assert text == BUILD.replace("name: build-it", "name: build-two")
    with pytest.raises(OrchestratorError, match="name"):
        orch.workflow_copy("build-it", "one", "other", "../escape")


def test_a_role_gains_nothing_in_your_folder(orch: Orchestrator, two: tuple[Path, Path]) -> None:
    one, _ = two
    granting = BACKEND.replace(
        "model: sonnet",
        "model: sonnet\nmcp: inherit\n"
        "setting_sources: [user, project]\ncodex_user_config: true\nowns: [api/]",
    )
    put(one / ".agents" / "roles" / "backend.md", granting)
    copied = orch.workflow_copy("build-it", "one")
    role = roles.load("backend")
    assert role.source == str(config.agents_home() / "roles" / "backend.md")
    assert not {"mcp", "setting_sources", "codex_user_config"} & set(role.loadout)
    assert role.owns == ["api/"]
    for left in ("mcp: inherit", "setting_sources: user, project", "codex_user_config: true"):
        assert any(f"left out `{left}`" in note for note in copied["notes"])


def test_copy_takes_the_output_schema_and_names_what_is_missing(
    orch: Orchestrator, two: tuple[Path, Path]
) -> None:
    one, other = two
    put(
        one / ".agents" / "roles" / "backend.md",
        BACKEND.replace("model: sonnet", "output_schema: backend.schema.json"),
    )
    put(one / ".agents" / "roles" / "backend.schema.json", '{"type": "object"}')
    (one / ".claude" / "agents" / "auditor.md").unlink()
    notes = orch.workflow_copy("build-it", "one", "other")["notes"]
    assert roles.output_schema(roles.load("backend", other), other) == {"type": "object"}
    assert [note for note in notes if "'auditor': no file found" in note]


def test_a_schema_that_is_a_role_does_not_go_along(
    orch: Orchestrator, two: tuple[Path, Path]
) -> None:
    folder = two[0] / ".agents" / "roles"
    put(folder / "backend.md", BACKEND.replace("model: sonnet", "output_schema: other.md"))
    put(folder / "other.md", BACKEND.replace("backend", "other") + "mcp: inherit\n")
    notes = orch.workflow_copy("build-it", "one")["notes"]
    assert any("other.md is no .json file" in note for note in notes)
    assert not (config.agents_home() / "roles" / "other.md").exists()


def test_a_failed_copy_leaves_no_workflow_without_its_roles(
    orch: Orchestrator, two: tuple[Path, Path]
) -> None:
    put(two[1] / ".agents" / "roles", "a file")
    with pytest.raises(OrchestratorError):
        orch.workflow_copy("build-it", "one", "other")
    assert not (two[1] / ".agents" / "workflows" / "build-it.yaml").exists()


@pytest.mark.parametrize("name", ["new\n", r"x\1", "Bad Name", "a/b"])
def test_a_name_that_is_no_file_name_is_refused(
    orch: Orchestrator, two: tuple[Path, Path], tmp_path: Path, name: str
) -> None:
    with pytest.raises(OrchestratorError, match="lowercase"):
        orch.workflow_copy("build-it", "one", "other", name)
    with pytest.raises(OrchestratorError, match="lowercase"):
        orch.workflow_import(put(tmp_path / "auditor.md", AUDITOR), "other", name)
    assert not (two[1] / ".agents").exists()


# importing


def test_import_of_our_own_file_brings_its_repos_roles(
    orch: Orchestrator, two: tuple[Path, Path], tmp_path: Path
) -> None:
    one, other = two
    orch.workflow_import(one / ".agents" / "workflows" / "build-it.yaml", "other")
    assert roles.load("backend", other).from_project
    loose = put(tmp_path / "loose" / "build-it.yaml", BUILD)
    notes = orch.workflow_import(loose)["notes"]
    assert any("'backend': no file found" in note for note in notes)
    with pytest.raises(OrchestratorError, match="import a workflow"):
        orch.workflow_import(put(tmp_path / "notes.txt", ""))
    with pytest.raises(OrchestratorError, match="unknown field"):
        orch.workflow_import(put(tmp_path / "bad.yaml", BUILD + "extra: 1\n"))


def test_import_of_a_subagent_says_what_a_role_has_not(
    orch: Orchestrator, two: tuple[Path, Path], tmp_path: Path
) -> None:
    file = put(tmp_path / "auditor.md", AUDITOR.replace("hooks: {}", "hooks: {}\nlead: true"))
    imported = orch.workflow_import(file, "other")
    assert imported["files"] == [str(two[1] / ".agents" / "roles" / "auditor.md")]
    assert roles.load("auditor", two[1]).description == "Audits a change"
    assert not roles.load("auditor", two[1]).lead
    said = " ".join(imported["notes"])
    for word in ("`lead`", "`hooks`", "`permissionMode`", "Bash(git *)", "mcp__docs__search"):
        assert word in said
    assert orch.workflow_import(file, "other")["files"] == []  # the same again
    file.write_text(AUDITOR + "More.\n")
    with pytest.raises(OrchestratorError, match="already in"):
        orch.workflow_import(file, "other")
    orch.workflow_import(file, "other", "auditor-two")
    assert roles.load("auditor-two", two[1]).prompt.endswith("More.")
    for bad in ("No frontmatter.\n", AUDITOR.replace("name: auditor", "name: lead")):
        with pytest.raises(OrchestratorError, match=r"auditor\.md"):
            orch.workflow_import(put(tmp_path / "auditor.md", bad), "other")


ARCHON = """\
name: Fix Issue
description: Sort an issue, then fix it.
provider: claude
model: sonnet
nodes:
  - id: classify
    prompt: "Classify: $ARGUMENTS"
    output_format:
      type: object
      properties:
        type: {type: string, enum: [BUG, FEATURE, QUESTION]}
      required: [type]
  - id: stop
    depends_on: [classify]
    when: "$classify.output.type == 'QUESTION'"
    cancel: Nothing to build.
  - id: investigate
    command: investigate
    depends_on: [classify]
    when: "$classify.output.type == 'BUG'"
    hooks: {}
  - id: plan
    prompt: Plan the feature.
    depends_on: [classify]
    when: "$classify.output.type != 'BUG' && $classify.output.type != 'QUESTION'"
  - id: implement
    depends_on: [investigate, plan]
    trigger_rule: none_failed_min_one_success
    loop:
      prompt: "Follow $investigate.output or $plan.output."
      until_bash: make test
      max_iterations: 5
  - id: security
    depends_on: [implement]
    prompt: Review the security.
    allowed_tools: [Read, Grep]
  - id: style
    depends_on: [implement]
    prompt: Review the style.
    model: haiku
  - id: approve
    depends_on: [security, style]
    wait: {form: approval, attention: "Good? See $security.output"}
  - id: rejected
    depends_on: [approve]
    when: "$approve.output.decision == 'reject'"
    cancel: Rejected.
  - id: publish
    depends_on: [approve]
    when: "$approve.output.decision == 'approve'"
    bash: make release-notes
"""


def test_import_of_an_archon_workflow(
    orch: Orchestrator, two: tuple[Path, Path], tmp_path: Path
) -> None:
    file = put(tmp_path / ".archon" / "workflows" / "fix-issue.yaml", ARCHON)
    put(
        tmp_path / ".archon" / "commands" / "investigate.md",
        "---\ndescription: Look\n---\nFind the cause of $ARGUMENTS.\n",
    )
    imported = orch.workflow_import(file, "other")
    found = workflows.find("fix-issue", two[1])
    steps.check(found, str(two[1]))  # a chat can start it
    by_id = {step["id"]: step for step in found.steps}
    assert list(by_id) == [
        *("classify", "if-end", "if-investigate", "investigate", "if-plan", "plan"),
        *("implement", "parallel-3", "approve", "publish"),
    ]
    assert by_id["classify"]["results"] == ["bug", "feature", "question"]
    assert by_id["if-end"]["branch"] == {
        "cases": [{"when": {"step": "classify", "result": "question"}, "go_to": "end"}],
        "otherwise": "if-investigate",
    }
    assert by_id["if-investigate"]["branch"]["otherwise"] == "if-plan"
    assert by_id["if-plan"]["branch"]["otherwise"] == "implement"
    # Not a bug and not a question leaves only a feature.
    whens = [case["when"] for case in by_id["if-plan"]["branch"]["cases"]]
    assert {"step": "classify", "result": "feature"} in whens
    told = by_id["investigate"]["agent"]["instructions"]
    assert told.startswith("Find the cause of $ARGUMENTS.")
    assert "`$ARGUMENTS`: the chat's task" in told
    assert by_id["investigate"]["output"] == "investigate.md"
    assert by_id["implement"]["loop"] == {
        "until": {"command": "make test"},
        "max_rounds": 5,
        "fresh_context": False,
    }
    security, style = by_id["parallel-3"]["parallel"]["steps"]
    assert security["agent"]["tools"] == ["Read", "Grep"]
    assert (security["agent"]["model"], style["agent"]["model"]) == ("sonnet", "haiku")
    assert by_id["approve"]["gate"] == {"show": "security.md", "ask": "Good? See `security.md`"}
    assert "make release-notes" in by_id["publish"]["agent"]["instructions"]
    assert found.end == {"action": "none"}
    said = "\n".join(imported["notes"])
    for words in ("left out `hooks`", "'publish': an agent runs its bash", "'rejected': left out"):
        assert words in said


def convert(*nodes: dict[str, Any], **fields: Any) -> tuple[dict[str, Any], str]:
    data = {"name": "mine", "description": "A test.", **fields, "nodes": list(nodes)}
    converted, notes = archon.convert(data, lambda name: None)
    assert workflows.check(converted, "mine") is None
    return converted, "\n".join(notes)


def test_impossible_cases_of_a_condition_are_dropped() -> None:
    schema = {"properties": {"kind": {"enum": ["a", "b", "c"]}}}
    converted, _ = convert(
        {"id": "sort", "prompt": "Sort.", "output_format": schema},
        {
            "id": "rest",
            "prompt": "Go.",
            "depends_on": ["sort"],
            "when": "$sort.output.kind != 'a' && $sort.output.kind != 'b'",
        },
    )
    assert converted["steps"][1]["branch"]["cases"] == [
        {"when": {"step": "sort", "result": "c"}, "go_to": "rest"}
    ]


def test_what_follows_a_skipped_node_is_skipped_too() -> None:
    schema = {"properties": {"go": {"type": "boolean"}}}
    converted, _ = convert(
        {"id": "ask", "prompt": "Ask.", "output_format": schema},
        {"id": "one", "prompt": "1", "depends_on": ["ask"], "when": "$ask.output.go == 'true'"},
        {"id": "two", "prompt": "2", "depends_on": ["one"]},
    )
    assert [step["id"] for step in converted["steps"]] == ["ask", "if-one", "one", "two"]
    assert converted["steps"][0]["results"] == ["go", "not_go"]
    assert converted["steps"][1]["branch"]["otherwise"] == "end"


def test_what_has_no_place_here_is_noted() -> None:
    converted, said = convert(
        {"id": "Fix It", "command": "gone", "model": "large", "retry": {"max_attempts": 2}},
        {"id": "end", "prompt": "$INPUTS.x", "depends_on": ["Fix It"], "when": "$x.output > 3"},
        {"id": "sub", "workflow": "other", "depends_on": ["end"]},
        {"id": "pause", "wait": {"duration_ms": 5}, "depends_on": ["sub"]},
        provider="pi",
        worktree={"enabled": True},
    )
    assert [step["id"] for step in converted["steps"]] == ["fix-it", "end-2"]
    for words in (
        "command file 'gone' was not found",
        "the model 'large' is not known",
        "left out `retry`",
        "`$INPUTS.x` has no value",
        "it always runs",
        "no step for `workflow`",
        "'pause': left out",
        "the workflow: there is no program 'pi'",
        "left out `worktree`",
        "no end",
    ):
        assert words in said


def test_values_of_the_wrong_kind_are_left_out() -> None:
    loop = {"prompt": "Go on.", "until_bash": "true", "max_iterations": float("inf")}
    converted, _ = convert(
        {"id": "a", "loop": loop, "timeout": float("inf"), "provider": ["x"]}, provider={"a": 1}
    )
    assert converted["steps"][0]["loop"]["max_rounds"] == 20
    assert "caps" not in converted["steps"][0]


def test_loops_that_end_on_a_field_or_an_older_signal() -> None:
    loop = {"prompt": "Go on.", "max_iterations": 50, "fresh_context": True}
    schema = {"properties": {"done": {"type": "boolean"}}}
    converted, said = convert(
        {"id": "field", "loop": {**loop, "until_field": "done"}, "output_format": schema},
        {"id": "signal", "loop": {**loop, "until": "COMPLETE"}, "depends_on": ["field"]},
    )
    field, signal = converted["steps"]
    assert field["loop"]["until"] == {"step": "field", "result": "done"}
    assert signal["loop"] == {
        "until": {"step": "signal", "result": "complete"},
        "max_rounds": 20,
        "fresh_context": True,
    }
    assert "as your result, instead of the signal" in signal["agent"]["instructions"]
    assert "at most 20 rounds" in said


def test_a_lone_steps_agent_edits_nothing_itself() -> None:
    """It is the chat's lead, in the main checkout; a parallel step has its own worktree."""
    tools = {"allowed_tools": ["Read", "Edit"]}
    converted, said = convert(
        {"id": "a", "prompt": "A", **tools},
        {"id": "b", "prompt": "B", "depends_on": ["a"], **tools},
        {"id": "c", "prompt": "C", "depends_on": ["a"]},
    )
    first, block = converted["steps"]
    assert first["agent"]["tools"] == ["Read"]
    assert block["parallel"]["steps"][0]["agent"]["tools"] == ["Read", "Edit"]
    assert "its workers do the edits" in said


@pytest.mark.parametrize(
    ("nodes", "reason"),
    [
        ([], "list of nodes"),
        ([{"prompt": "x"}], "with an id"),
        ([{"id": "a", "prompt": "x"}, {"id": "a", "prompt": "x"}], "another node"),
        ([{"id": "a", "prompt": "x", "depends_on": ["b"]}], "not a node"),
        (
            [
                {"id": "a", "prompt": "x", "depends_on": ["b"]},
                {"id": "b", "prompt": "x", "depends_on": ["a"]},
            ],
            "depend on each other: a, b",
        ),
        ([{"id": "a", "include": "other"}], "none of them"),
        ([{"id": "a", "prompt": "x" * 20_001}], "20,000"),
    ],
)
def test_a_graph_that_cannot_be_read_is_refused(nodes: list[dict], reason: str) -> None:
    with pytest.raises(workflows.WorkflowError, match=reason):
        archon.convert({"name": "x", "nodes": nodes}, lambda name: None)


def test_the_commands(orch: Orchestrator, two: tuple[Path, Path], tmp_path: Path) -> None:
    runner = CliRunner()
    done = runner.invoke(
        cli.app, ["workflow", "copy", "build-it", "-p", "one", "--to", "other", "--as", "ours"]
    )
    assert done.exit_code == 0, done.output
    assert f"wrote {two[1] / '.agents' / 'workflows' / 'ours.yaml'}" in done.output
    file = put(tmp_path / "flow.yaml", yaml.safe_dump(yaml.safe_load(ARCHON)))
    done = runner.invoke(cli.app, ["workflow", "import", str(file)])
    assert done.exit_code == 0, done.output
    assert "Check these:\n  - " in done.output
    assert (config.agents_home() / "workflows" / "fix-issue.yaml").is_file()
    done = runner.invoke(cli.app, ["workflow", "import", str(file)])
    assert done.exit_code == 1


def test_the_editors_routes(orch: Orchestrator, two: tuple[Path, Path]) -> None:
    client = TestClient(app, base_url="http://localhost")

    def post(path: str, body: dict[str, Any]) -> Any:
        return client.post(path, json=body, headers={"origin": "http://localhost"})

    read = post("/api/workflows/convert", {"text": ARCHON}).json()
    assert read["error"] is None
    assert workflows.parse(read["text"]) == read["data"]
    assert any("command file 'investigate' was not found" in note for note in read["notes"])
    ours = post("/api/workflows/convert", {"text": BUILD}).json()
    assert (ours["text"], ours["error"], ours["notes"]) == (BUILD, None, [])
    gate_first = BUILD.replace("  - id: build ", "  - {id: ok, gate: {ask: Go on}}\n  - id: build ")
    ours = post("/api/workflows/convert", {"text": gate_first}).json()
    assert any("no agent step" in note for note in ours["notes"])
    for bad in ("nodes: []", "- a list"):
        read = post("/api/workflows/convert", {"text": bad}).json()
        assert (read["text"], read["data"]) == (bad, None)
        assert read["error"]["message"]
    body = {"name": "build-it", "project": "one", "to": "other"}
    assert len(post("/api/workflows/copy", body).json()["files"]) == 3
    assert post("/api/workflows/copy", {**body, "to": None}).status_code == 200
    assert (config.agents_home() / "workflows" / "build-it.yaml").is_file()
    again = post("/api/workflows/copy", body)
    assert again.status_code == 400
    assert "already in" in again.json()["error"]
