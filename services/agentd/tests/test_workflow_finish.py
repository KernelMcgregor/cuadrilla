"""Finishing a task as its workflow says (task_workflow.Finish): who commits (commit_guard.py
for the agents in the lead's worktree), whether a pull request opens and whether the curator
runs."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
import yaml
from fakeprovider import FakeClaude, claude_runs

from agentd import commit_guard, config, providers, task_workflow
from agentd.errors import OrchestratorError
from agentd.models import RunStatus
from agentd.runner import COMMIT_NEEDS_HOOKS
from agentd.service import Orchestrator
from agentd.task_workflow import Finish

GIT = "git"  # kept apart from its subcommand, so no line here reads as a command


@pytest.fixture
def claude(orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch) -> str:
    """FakeClaude as `claude`, here and in runners. Returns the project."""
    monkeypatch.setenv(
        "ORCH_PROVIDERS", "fake=fakeprovider:FakeProvider,claude=fakeprovider:FakeClaude"
    )
    monkeypatch.setitem(providers.PROVIDERS, "claude", FakeClaude())
    return project


def finishing(
    orch: Orchestrator,
    project: str,
    provider: str = "fake",
    worktrees: str | None = None,
    **finish: object,
) -> str:
    """A lead (in the checkout) of the workflow `finishing` with this `finish` and
    `team.worktrees`; its id."""
    folder = Path(orch.project(project).path) / ".agents" / "workflows"
    folder.mkdir(parents=True, exist_ok=True)
    data = {
        "name": "finishing",
        "description": "Finish to test.",
        "roles": {"lead": {"model": "opus"}, "worker": {"model": "sonnet"}},
        "gates": {"plan": False},
        "team": {"worktrees": worktrees} if worktrees else {},
        "finish": finish,
    }
    (folder / "finishing.yaml").write_text(yaml.safe_dump(data))
    return orch.create_agent(
        project, role="lead", provider=provider, worktree=False, workflow="finishing"
    ).id


# -- the guard -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    "command",
    [
        f"{GIT} commit -m 'done'",
        f"{GIT} -C /tmp/x commit --amend",
        f"cd src && {GIT} add . && {GIT} commit -m x",
        f"GIT_AUTHOR_NAME=a {GIT} commit",
        f"/usr/bin/{GIT} --no-pager commit",
        f"({GIT} commit)",
        f"echo `{GIT} commit -m x`",
    ],
)
def test_a_commit_is_spotted(command: str) -> None:
    assert commit_guard.commits(command)


@pytest.mark.parametrize(
    "command",
    [f"{GIT} status", f"{GIT} log --grep commit", f"echo {GIT} commit", "commit", "ls; pwd"],
)
def test_other_commands_pass(command: str) -> None:
    assert not commit_guard.commits(command)


def test_the_guard_refuses_a_commit_and_fails_closed() -> None:
    def call(command: object, tool: str = "Bash") -> dict:
        return {"tool_name": tool, "tool_input": {"command": command}}

    assert commit_guard.check(call(f"{GIT} commit -m x")) == commit_guard.REFUSED
    assert commit_guard.check(call(f"{GIT} diff")) is None
    assert commit_guard.check(call(f"{GIT} diff", tool="Write")).startswith("Refused")
    assert commit_guard.check(call(None)).startswith("Refused")
    assert commit_guard.check("not a call").startswith("Refused")


def test_the_guard_exits_two_with_the_reason(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    payload = {"tool_name": "Bash", "tool_input": {"command": f"{GIT} commit"}}
    monkeypatch.setattr("sys.stdin.read", lambda: json.dumps(payload))
    assert commit_guard.main() == 2
    assert "the lead commits" in capsys.readouterr().err
    monkeypatch.setattr("sys.stdin.read", lambda: "{")
    assert commit_guard.main() == 2  # fails closed


def heredoc(body: str, before: str = f'{GIT} commit -m "$(cat <<', after: str = ')"') -> str:
    return f"{before}'EOF'\n{body}\nEOF\n{after}"


LONG = "Show the odds of every source on the home strip and keep the strip as it was"


@pytest.mark.parametrize(
    ("command", "subject"),
    [
        (f"{GIT} commit -m 'Fix the login'", "Fix the login"),
        (f'{GIT} add . && {GIT} commit -am "Fix (all) the; login"', "Fix (all) the; login"),
        (f"{GIT} -C /tmp/x commit --message='Fix it' -m 'Why.'", "Fix it"),
        (f"{GIT} commit --message 'Fix it' && {GIT} push", "Fix it"),
        (f"{GIT} commit -q -m'Fix it'", "Fix it"),
        (f"GIT_AUTHOR_NAME=a {GIT} commit -m 'Fix it\n\nA body; (long).'", "Fix it"),
        # Git reads the lines up to the first blank one as the subject.
        (f"{GIT} commit -m 'Fix it\nand that'", "Fix it and that"),
        (f"cd src\n{GIT} commit -m 'Fix it'", "Fix it"),
        (f"{GIT} commit \\\n  -m 'Fix it' \\\n  -m 'Why.'", "Fix it"),
        (heredoc('Fix it\n\nIt\'s "quoted" (twice).'), "Fix it"),
        (heredoc("Fix it\n\nWhy.", f"{GIT} commit -F - <<", ""), "Fix it"),
        (heredoc("Fix it\n\nWhy.", f"{GIT} commit --file=- <<", ""), "Fix it"),
    ],
)
def test_the_subject_of_a_commit_is_read(command: str, subject: str) -> None:
    assert commit_guard.subjects(command) == [subject]


@pytest.mark.parametrize(
    "command",
    [
        f"{GIT} commit",
        f"{GIT} commit --amend --no-edit",
        f"{GIT} commit -F message.txt",
        f'{GIT} commit -m "$(cat message.txt)"',
        f"{GIT} log --grep commit -m x",
        f"{GIT} commit -m 'never closed",
        f"echo {GIT} commit -m x",
    ],
)
def test_a_subject_the_command_does_not_say_is_left_alone(command: str) -> None:
    assert commit_guard.subjects(command) == []


def test_a_long_subject_is_warned_of_and_never_refused(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def run(payload: str) -> str:
        monkeypatch.setattr("sys.stdin.read", lambda: payload)
        assert commit_guard.main([commit_guard.SUBJECTS]) == 0
        return capsys.readouterr().out

    def commit(subject: str) -> str:
        command = f"{GIT} commit -m '{subject}'"
        return json.dumps({"tool_name": "Bash", "tool_input": {"command": command}})

    assert len(LONG) > commit_guard.SUBJECT
    said = json.loads(run(commit(LONG)))["hookSpecificOutput"]
    assert said["hookEventName"] == "PreToolUse"
    assert f"{len(LONG)} characters" in said["additionalContext"]
    assert "permissionDecision" not in said  # the CLI's own checks still decide
    assert run(commit("x" * commit_guard.SUBJECT)) == ""
    assert run("{") == ""  # a warning that fails stops nothing


# -- who commits ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("given", "expected"),
    [
        ({}, Finish("lead", True, True)),
        ({"commits": "workers", "pr": False, "curator": False}, Finish("workers", False, False)),
        ({"commits": "everyone", "pr": "no"}, Finish("lead", True, True)),
    ],
)
def test_each_finish_setting_has_a_default(given: dict, expected: Finish) -> None:
    assert Finish.of(given) == expected


def test_only_agents_in_the_leads_worktree_are_refused(orch: Orchestrator, project: str) -> None:
    lead = finishing(orch, project, commits="lead")
    shared = orch.create_agent(project, parent_id=lead, worktree=False)
    own = orch.create_agent(project, parent_id=lead)  # a worktree of its own

    refused = task_workflow.commits_refused
    assert refused(orch.store, orch.agent(shared.id))
    assert not refused(orch.store, orch.agent(own.id))
    assert not refused(orch.store, orch.agent(lead))


def test_in_a_shared_worktree_only_the_lead_commits(orch: Orchestrator, project: str) -> None:
    lead = finishing(orch, project, worktrees="shared", commits="lead")
    host = orch.create_agent(project, parent_id=lead)  # creates the task's worktree
    joiner = orch.create_agent(project, parent_id=lead)
    own = orch.create_agent(project, parent_id=lead, worktree=True)

    refused = task_workflow.commits_refused
    assert host.owns_worktree and joiner.cwd == host.cwd
    assert refused(orch.store, orch.agent(host.id))
    assert refused(orch.store, orch.agent(joiner.id))
    assert not refused(orch.store, orch.agent(own.id))
    assert not refused(orch.store, orch.agent(lead))


def test_archiving_the_shared_worktrees_creator_keeps_its_workers_refused(
    orch: Orchestrator, project: str
) -> None:
    lead = finishing(orch, project, worktrees="shared", commits="lead")
    host = orch.create_agent(project, parent_id=lead)
    joiner = orch.create_agent(project, parent_id=lead)
    orch.archive(host.id, confirm=True)
    second = orch.create_agent(project, parent_id=lead)  # a new worktree: host's is archived
    own = orch.create_agent(project, parent_id=lead, worktree=True)

    refused = task_workflow.commits_refused
    assert second.owns_worktree and second.cwd != host.cwd
    assert refused(orch.store, orch.agent(joiner.id))
    assert refused(orch.store, orch.agent(second.id))
    assert not refused(orch.store, orch.agent(own.id))
    assert (
        "- Commits: you commit the task's work, in the task's worktrees with"
        f" `git -C {host.cwd}` or `git -C {second.cwd}`; the agents in them may not."
        in task_workflow.brief(orch.store, orch.agent(lead))
    )


def test_an_archived_worktree_no_one_works_in_is_not_the_tasks(
    orch: Orchestrator, project: str
) -> None:
    lead = finishing(orch, project, worktrees="shared", commits="lead")
    host = orch.create_agent(project, parent_id=lead)
    orch.archive(host.id, confirm=True)

    assert task_workflow.task_worktrees(orch.store, orch.agent(lead)) == []
    assert "(the first worker you start creates it)" in task_workflow.brief(
        orch.store, orch.agent(lead)
    )


def test_in_a_shared_worktree_workers_commit_when_the_workflow_says_so(
    orch: Orchestrator, project: str
) -> None:
    lead = finishing(orch, project, worktrees="shared", commits="workers")
    host = orch.create_agent(project, parent_id=lead)
    joiner = orch.create_agent(project, parent_id=lead)

    assert not task_workflow.commits_refused(orch.store, orch.agent(host.id))
    assert not task_workflow.commits_refused(orch.store, orch.agent(joiner.id))


def test_the_leads_brief_names_the_shared_worktree_it_commits_in(
    orch: Orchestrator, project: str
) -> None:
    lead = finishing(orch, project, worktrees="shared", commits="lead")

    before = task_workflow.brief(orch.store, orch.agent(lead))
    host = orch.create_agent(project, parent_id=lead)
    after = task_workflow.brief(orch.store, orch.agent(lead))

    assert (
        "- Commits: you commit the task's work, in the task's worktree with `git -C` and its"
        " path (the first worker you start creates it); the agents in it may not." in before
    )
    assert (
        "- Commits: you commit the task's work, in the task's worktree with"
        f" `git -C {host.cwd}`; the agents in it may not." in after
    )


def test_workers_commit_when_the_workflow_says_so(orch: Orchestrator, project: str) -> None:
    lead = finishing(orch, project, commits="workers")
    shared = orch.create_agent(project, parent_id=lead, worktree=False)

    assert not task_workflow.commits_refused(orch.store, orch.agent(shared.id))
    assert "Commits" not in task_workflow.brief(orch.store, orch.agent(shared.id))


def guards_of(orch: Orchestrator, agent_id: str) -> list[str]:
    orch.send(agent_id, "hello")
    done, _ = orch.wait([agent_id], timeout=30)
    run = orch.store.runs_of(agent_id)[-1]
    assert done and run.status is RunStatus.DONE, run.error
    (seen,) = claude_runs(config.run_dir(run.id))
    argv = seen["argv"]
    if "--settings" not in argv:
        return []
    settings = json.loads(argv[argv.index("--settings") + 1])
    return [
        hook["command"]
        for entry in settings.get("hooks", {}).get("PreToolUse", [])
        for hook in entry["hooks"]
    ]


def test_a_shared_workers_turn_runs_with_the_commit_guard(orch: Orchestrator, claude: str) -> None:
    lead = finishing(orch, claude, provider="claude", commits="lead")
    shared = orch.create_agent(claude, provider="claude", parent_id=lead, worktree=False)

    (refuses,) = [each for each in guards_of(orch, shared.id) if "commit_guard.py" in each]
    assert commit_guard.SUBJECTS not in refuses and refuses.endswith("|| exit 2")
    # The lead commits: it is only warned of a long subject.
    (warns,) = [each for each in guards_of(orch, lead) if "commit_guard.py" in each]
    assert warns.endswith(commit_guard.SUBJECTS)


def test_without_hooks_a_refused_workers_turn_never_starts(
    orch: Orchestrator, claude: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = finishing(orch, claude, provider="claude", commits="lead")
    shared = orch.create_agent(claude, provider="claude", parent_id=lead, worktree=False)
    monkeypatch.setenv("FAKE_HOOKS", "off")
    monkeypatch.setenv("ORCH_CANARY_SECONDS", "1")

    orch.send(shared.id, "hello")
    done, _ = orch.wait([shared.id], timeout=30)
    run = orch.store.runs_of(shared.id)[-1]

    assert done and run.status is RunStatus.FAILED and run.error == COMMIT_NEEDS_HOOKS
    orch.send(lead, "hello")  # the lead is not guarded: it runs without hooks
    done, _ = orch.wait([lead], timeout=30)
    assert done and orch.store.runs_of(lead)[-1].status is RunStatus.DONE


def test_a_refused_worker_is_told_who_commits(orch: Orchestrator, project: str) -> None:
    lead = finishing(orch, project)
    shared = orch.create_agent(project, parent_id=lead, worktree=False)

    brief = task_workflow.brief(orch.store, orch.agent(shared.id))

    assert brief.startswith("## Workflow `finishing`\n- Questions: ")
    assert brief.endswith(
        "\n- Commits: your lead commits this task's work. Leave your changes uncommitted and"
        " tell your lead they are ready."
    )


# -- the lead's brief, pull request and curator ---------------------------------------------


def test_the_leads_brief_states_the_finish(orch: Orchestrator, project: str) -> None:
    lead = finishing(orch, project, commits="lead", pr=True, curator=True)

    brief = task_workflow.brief(orch.store, orch.agent(lead))

    assert "- Commits: you commit the task's work; the agents in your worktree may not." in brief
    assert task_workflow.COMMIT_MESSAGE in brief
    assert "- Pull request: before you open one, ask the user" in brief
    # Before the pull request: its notes ride in it, and nothing runs once it is merged.
    assert (
        "- Knowledge base: once the work is done and before you open the pull request, spawn"
        " the `curator`" in brief
    )
    assert "its notes go in the pull request" in brief


def test_without_a_pull_request_the_curator_runs_once_the_task_is_done(
    orch: Orchestrator, project: str
) -> None:
    lead = finishing(orch, project, pr=False, curator=True)

    brief = task_workflow.brief(orch.store, orch.agent(lead))

    assert "- Knowledge base: once the task is done, spawn the `curator`" in brief


def test_a_task_without_pr_or_curator_says_so(orch: Orchestrator, project: str) -> None:
    lead = finishing(orch, project, commits="workers", pr=False, curator=False)

    brief = task_workflow.brief(orch.store, orch.agent(lead))

    assert "- Commits: each agent commits its own work." in brief
    assert "- Pull request: this task opens none: report the checked work instead." in brief
    assert "- Knowledge base: this task runs no curator." in brief


def test_without_the_curator_its_role_is_refused(orch: Orchestrator, project: str) -> None:
    lead = finishing(orch, project, curator=False)

    with pytest.raises(OrchestratorError, match="runs no curator"):
        orch.create_agent(project, role="curator", provider="fake", parent_id=lead)


def test_with_the_curator_the_lead_may_start_it(orch: Orchestrator, claude: str) -> None:
    lead = finishing(orch, claude, provider="claude", curator=True)

    # On a provider that enforces the curator's owned paths (.knowledge/).
    orch.create_agent(claude, role="curator", provider="claude", parent_id=lead, worktree=False)
