"""The agents a workflow's step may start (`sub_agents`; step_team.py, core/made_agents.py,
docs/workflows.md#sub-agents): which, how many at once, where they work, and what an agent the
step's lead makes itself may do."""

from __future__ import annotations

import subprocess
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest
from test_step_runner import (
    current,
    end_turn,
    launched,  # noqa: F401  (turns are queued and never run)
    start,
)

from agentd import (
    capabilities,
    config,
    loadout,
    mcp_server,
    providers,
    record,
    roles,
    runner,
    step_runs,
    task_workflow,
)
from agentd.core import archive, folders, steps
from agentd.errors import OrchestratorError
from agentd.models import Agent, RunStatus
from agentd.service import Orchestrator

ROLE = "---\nname: {0}\ndescription: Does the {0}.\n{1}---\nYou do the {0}.\n"
WRITTEN = "You move the schema.\nTouch nothing else."


def saved(orch: Orchestrator, project: str, name: str, more: str = "") -> None:
    folder = Path(orch.project(project).path) / ".agents" / "roles"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{name}.md").write_text(ROLE.format(name, more))


def flow(sub: dict[str, Any] | None, **more: Any) -> dict[str, Any]:
    agent: dict[str, Any] = {"instructions": "Build it.", "role": "builder"}
    return {
        "name": "fans-out",
        "description": "A build that fans out, then a check.",
        "steps": [
            {"id": "build", "agent": {**agent, **({"sub_agents": sub} if sub else {})}},
            {"id": "check", "agent": {"instructions": "Check it."}},
        ],
        "end": {"action": "none"},
        **more,
    }


def begin(
    orch: Orchestrator,
    project: str,
    monkeypatch: pytest.MonkeyPatch,
    sub: dict[str, Any] | None,
    builder: str = "",
    **more: Any,
) -> str:
    """A chat in its step `build`, whose lead has written its roles; the MCP tools act as it."""
    saved(orch, project, "builder", builder)
    saved(orch, project, "frontend")
    saved(orch, project, "backend")
    lead = start(orch, project, flow(sub, **more))
    runner.task_roles(orch.store, orch.agent(lead), orch.project(project))
    monkeypatch.setenv("ORCH_AGENT_ID", lead)
    return lead


def spawn(orch: Orchestrator, **options: Any) -> Agent:
    return orch.agent(mcp_server.spawn_agent("Do your part.", **options)["id"])


def make(orch: Orchestrator, instructions: str = WRITTEN, **options: Any) -> Agent:
    return orch.agent(mcp_server.make_agent(instructions, "Do your part.", **options)["id"])


def finish(orch: Orchestrator, agent: Agent) -> None:
    for run in orch.store.active_runs(agent.id):
        orch.store.finish_run(run.id, RunStatus.DONE)


def brief(orch: Orchestrator, agent_id: str) -> str:
    return task_workflow.brief(orch.store, orch.agent(agent_id))


def role_of(orch: Orchestrator, agent: Agent) -> roles.Role:
    return task_workflow.role_of(orch.store, agent, orch.project(agent.project or "").path)


def git(cwd: str | Path, *args: str) -> str:
    who = ("-c", "user.name=t", "-c", "user.email=t@example.com")
    done = subprocess.run(["git", *who, *args], cwd=cwd, check=True, capture_output=True, text=True)
    return done.stdout.strip()


# -- which agents -----------------------------------------------------------------------------


def test_roles_only_starts_the_saved_roles_it_names(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = begin(orch, project, monkeypatch, {"from": "roles", "roles": ["frontend", "backend"]})

    assert spawn(orch, role="frontend").role == "frontend"
    with pytest.raises(Exception, match="these saved roles only, not 'worker': frontend, backend"):
        spawn(orch)
    with pytest.raises(Exception, match="'build' starts saved roles only: frontend, backend"):
        make(orch)

    assert len(orch.store.list_agents(project)) == 2  # the refused ones left nothing
    said = brief(orch, lead)
    assert "whatever your role says: only the saved roles `frontend`, `backend`." in said
    assert "make_agent" not in said


def test_roles_and_own_starts_the_saved_roles_and_makes_agents(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = begin(orch, project, monkeypatch, {"from": "roles_and_own", "roles": ["frontend"]})

    assert spawn(orch, role="frontend").role == "frontend"
    made = make(orch, name="schema")
    assert made.role == f"own.build.{made.id}"
    assert role_of(orch, made).prompt == WRITTEN
    with pytest.raises(Exception, match="not 'backend': frontend; or make one yourself"):
        spawn(orch, role="backend")
    with pytest.raises(Exception, match="not both"):
        orch.create_agent(project, parent_id=lead, role="frontend", instructions=WRITTEN)

    said = brief(orch, lead)
    assert "the saved roles `frontend`, and agents you make yourself" in said


def test_own_starts_no_saved_role(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = begin(orch, project, monkeypatch, {"from": "own"})

    assert make(orch).role.startswith("own.")
    with pytest.raises(Exception, match="starts no saved role: make one yourself"):
        spawn(orch, role="frontend")
    with pytest.raises(Exception, match="are empty"):
        make(orch, "  \n")
    with pytest.raises(Exception, match="of at most 20000"):
        make(orch, "x" * 20_001)

    assert "no saved role, only agents you make yourself" in brief(orch, lead)


def test_a_step_without_sub_agents_goes_by_the_team_and_makes_none(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = begin(orch, project, monkeypatch, None, team={"max_subagents": 1})

    spawn(orch, role="backend")
    with pytest.raises(Exception, match="'fans-out' runs at most 1 sub-agents at once"):
        spawn(orch, role="frontend")
    with pytest.raises(Exception, match="only a workflow's step whose `sub_agents`"):
        make(orch)
    with pytest.raises(OrchestratorError, match="only the lead of a workflow's step"):
        orch.create_agent(project, instructions=WRITTEN)

    assert "Agents you may start" not in brief(orch, lead)


def test_the_next_step_has_its_own_rules(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = begin(orch, project, monkeypatch, {"from": "own"})
    made = make(orch)

    end_turn(orch)
    end_turn(orch)  # what the made agent's end started
    while current(orch, lead).step == "build":
        end_turn(orch)

    assert spawn(orch, role="frontend").role == "frontend"
    with pytest.raises(Exception, match="is one agent's own"):
        spawn(orch, role=made.role)
    with pytest.raises(Exception, match="made by the lead of another step"):
        mcp_server.send_message(made.id, "More.")


def test_a_role_that_only_the_workflow_names_can_be_started(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    sub = {"from": "roles", "roles": ["tests"]}
    begin(orch, project, monkeypatch, sub, roles={"tests": {"model": "haiku"}})

    tester = spawn(orch, role="tests")

    assert role_of(orch, tester).model == "haiku"
    finish(orch, tester)
    mcp_server.send_message(tester.id, "Once more.")


@pytest.mark.parametrize(
    ("name", "says"), [("nobody", "unknown role 'nobody'"), ("chief", "may not start 'chief'")]
)
def test_a_chat_refuses_a_role_that_does_not_load_or_that_leads(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch, name: str, says: str
) -> None:
    saved(orch, project, "chief", "lead: true\n")

    with pytest.raises(OrchestratorError, match=f"step 'build': .*{says}"):
        begin(orch, project, monkeypatch, {"from": "roles", "roles": [name]})

    assert orch.store.list_agents(project) == []


def test_a_role_that_turned_into_a_lead_is_refused_when_it_is_started(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    begin(orch, project, monkeypatch, {"from": "roles", "roles": ["frontend"]})
    saved(orch, project, "frontend", "lead: true\n")

    with pytest.raises(Exception, match="starts no lead"):
        spawn(orch, role="frontend")


def test_the_agent_of_a_parallel_step_without_sub_agents_runs_none(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead, front, back = fan_out(orch, project, monkeypatch, {"from": "own"}, None)

    assert "spawn_agent" not in mcp_server.removed_tools(front.id)
    assert {"spawn_agent", mcp_server.MAKE_TOOL} <= set(mcp_server.removed_tools(back.id))
    assert task_workflow.step_starts_agents(orch.store, front)  # its turn runs as a lead's
    assert not task_workflow.step_starts_agents(orch.store, back)
    assert not task_workflow.step_starts_agents(orch.store, orch.agent(lead))
    assert "Agents you may start" not in brief(orch, back.id)
    monkeypatch.setenv("ORCH_AGENT_ID", back.id)
    with pytest.raises(Exception, match="only a workflow's step whose `sub_agents`"):
        make(orch)


# -- in parallel steps ------------------------------------------------------------------------


def fanned(front: dict[str, Any] | None, back: dict[str, Any] | None) -> dict[str, Any]:
    def step(name: str, sub: dict[str, Any] | None) -> dict[str, Any]:
        return {
            "id": name,
            "agent": {"instructions": f"Do {name}.", **({"sub_agents": sub} if sub else {})},
        }

    return {
        "name": "fans-out-twice",
        "description": "Two parallel steps that each fan out, then a check.",
        "steps": [
            {"id": "plan", "agent": {"instructions": "Plan it."}},
            {"id": "both", "parallel": {"steps": [step("front", front), step("back", back)]}},
            {"id": "check", "agent": {"instructions": "Check it."}},
        ],
        "end": {"action": "none"},
        "team": {"worktrees": "shared", "max_subagents": 1},
    }


def fan_out(
    orch: Orchestrator,
    project: str,
    monkeypatch: pytest.MonkeyPatch,
    front: dict[str, Any] | None,
    back: dict[str, Any] | None,
) -> tuple[str, Agent, Agent]:
    """A chat at its parallel steps `front` and `back`, each in its worktree."""
    for who in ("AUTHOR", "COMMITTER"):
        monkeypatch.setenv(f"GIT_{who}_NAME", "t")
        monkeypatch.setenv(f"GIT_{who}_EMAIL", "t@example.com")
    saved(orch, project, "frontend")
    saved(orch, project, "backend")
    lead = start(orch, project, fanned(front, back))
    end_turn(orch)
    rows = step_runs.inside(orch.store, current(orch, lead))
    found = [orch.agent(row.agent_id or "") for row in rows]
    for agent in found:
        if orch.project(project).git:
            runner.prepare_workspace(agent, orch.project(project))
        else:  # its copy, as its runner makes it
            folders.make_copy(orch.store, agent, orch.project(project))
        runner.task_roles(orch.store, agent, orch.project(project))
    return lead, found[0], found[1]


def commit(where: str, name: str) -> None:
    (Path(where) / name).write_text("x\n")
    git(where, "add", "-A")
    git(where, "commit", "-qm", name)


def settle(orch: Orchestrator) -> None:
    """End every turn, and the turns those endings queue, as their runners would."""
    for _ in range(10):
        if not orch.store.active_runs():
            return
        end_turn(orch)
    pytest.fail("turns keep coming")


def test_two_parallel_steps_each_fan_out_within_their_own_limit_and_join(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    front_sub = {"from": "roles_and_own", "roles": ["frontend"], "max_at_once": 1}
    back_sub = {"from": "roles", "roles": ["backend"], "max_at_once": 2, "worktrees": "separate"}
    lead, front, back = fan_out(orch, project, monkeypatch, front_sub, back_sub)

    assert "spawn_agent" not in mcp_server.removed_tools(front.id)
    assert mcp_server.MAKE_TOOL not in mcp_server.removed_tools(front.id)
    assert mcp_server.MAKE_TOOL in mcp_server.removed_tools(back.id)
    assert "request_decision" in mcp_server.removed_tools(front.id)  # it asks its lead
    said = brief(orch, front.id)
    assert "Agents you may start, whatever your role says: the saved roles `frontend`" in said
    assert "at most 1 sub-agents at once" in said and "share your worktree" in said
    assert "Merge the branches you keep into your worktree" in brief(orch, back.id)

    monkeypatch.setenv("ORCH_AGENT_ID", front.id)
    helper = spawn(orch, role="frontend")
    assert (helper.cwd, helper.branch) == (front.cwd, None)  # the step's worktree
    with pytest.raises(Exception, match="'front' runs at most 1 agents at once, and 1 are"):
        make(orch)
    with pytest.raises(Exception, match="not 'backend'"):
        spawn(orch, role="backend")

    monkeypatch.setenv("ORCH_AGENT_ID", back.id)
    commit(back.cwd, "base.py")
    first, second = spawn(orch, role="backend"), spawn(orch, role="backend")  # not front's
    assert first.cwd != second.cwd != back.cwd
    assert first.base_ref == second.base_ref == back.branch
    with pytest.raises(Exception, match="'back' runs at most 2 agents at once"):
        spawn(orch, role="backend")

    commit(front.cwd, "front.py")
    for agent in (first, second):
        runner.prepare_workspace(agent, orch.project(project))
        commit(agent.cwd, f"{agent.id}.py")
        git(back.cwd, "merge", "-q", agent.branch or "")
    settle(orch)

    assert current(orch, lead).step == "check"
    joined = task_workflow.shared_worktree(orch.store, orch.agent(lead), orch.project(project).path)
    assert joined is not None and joined.id == front.id
    files = set(git(front.cwd, "ls-files").split())
    assert files == {"front.py", "base.py", f"{first.id}.py", f"{second.id}.py"}
    assert {back.id, helper.id, first.id, second.id} <= set(orch.store.archived())


def test_without_git_a_parallel_steps_agents_work_in_or_from_its_copy(
    orch: Orchestrator, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = tmp_path / "sales"
    folder.mkdir()
    plain = orch.add_project(str(folder), "sales", "fake").name
    front_sub = {"from": "roles", "roles": ["frontend"]}
    back_sub = {"from": "roles", "roles": ["backend"], "worktrees": "separate"}
    lead, front, back = fan_out(orch, plain, monkeypatch, front_sub, back_sub)

    monkeypatch.setenv("ORCH_AGENT_ID", front.id)
    helper = spawn(orch, role="frontend")
    monkeypatch.setenv("ORCH_AGENT_ID", back.id)
    other = spawn(orch, role="backend")

    assert helper.cwd == front.cwd and not helper.owns_copy  # the step's copy
    assert other.owns_copy and other.base_ref == back.id  # a copy of the step's
    assert lead not in (helper.cwd, other.base_ref)
    assert "they share your copy of the folder" in brief(orch, front.id)
    assert "Bring the changes you keep into your copy" in brief(orch, back.id)


def test_a_parallel_step_that_is_not_taken_stops_its_agents(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    sub = {"from": "roles", "roles": ["frontend"]}
    lead, front, back = fan_out(orch, project, monkeypatch, sub, sub)
    monkeypatch.setenv("ORCH_AGENT_ID", back.id)
    helper = spawn(orch, role="frontend")
    stopped: list[str] = []
    monkeypatch.setattr(
        steps.launcher, "stop_soon", lambda store, agent_id: stopped.append(agent_id)
    )

    steps._drop(orch.store, step_runs.parallel_step(orch.store, back.id))

    assert stopped == [back.id, helper.id]


@pytest.mark.parametrize(("source", "listed"), [("roles", False), ("own", True)])
def test_only_a_step_that_may_make_agents_lists_the_tool(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch, source: str, listed: bool
) -> None:
    sub = {"from": source, **({"roles": ["frontend"]} if source == "roles" else {})}
    lead = begin(orch, project, monkeypatch, sub)

    assert (mcp_server.MAKE_TOOL not in mcp_server.removed_tools(lead)) is listed
    assert mcp_server.MAKE_TOOL in mcp_server.removed_tools(None)


# -- how many at once -------------------------------------------------------------------------


def test_the_steps_limit_replaces_the_teams(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    sub = {"from": "roles", "roles": ["frontend"], "max_at_once": 2}
    lead = begin(orch, project, monkeypatch, sub, team={"max_subagents": 1})

    first, second = spawn(orch, role="frontend"), spawn(orch, role="frontend")
    with pytest.raises(Exception, match="'build' runs at most 2 agents at once, and 2 are running"):
        spawn(orch, role="frontend")
    assert "at most 2 sub-agents at once" in brief(orch, lead)

    finish(orch, first)
    spawn(orch, role="frontend")
    with pytest.raises(Exception, match="at most 2 agents at once"):  # an idle one counts again
        mcp_server.send_message(first.id, "More.")
    mcp_server.send_message(second.id, "And then this.")  # it waits behind its own turn


def test_agents_started_at_the_same_moment_keep_to_the_limit(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    sub = {"from": "roles_and_own", "roles": ["frontend"], "max_at_once": 2}
    lead = begin(orch, project, monkeypatch, sub)
    together = threading.Barrier(6)
    checked = task_workflow.check_team

    def check_team(*args: Any, **more: Any) -> None:
        checked(*args, **more)
        together.wait(30)  # every call has found room before any adds its agent

    monkeypatch.setattr(task_workflow, "check_team", check_team)

    def one(n: int) -> bool:
        try:
            make(orch) if n % 2 else spawn(orch, role="frontend")
        except OrchestratorError as exc:
            assert "at most 2 agents at once" in str(exc)
            return False
        return True

    with ThreadPoolExecutor(6) as pool:
        assert sum(pool.map(one, range(6))) == 2

    assert len(orch.store.list_agents(project)) == 3
    files = list((task_workflow.task_dir(orch.agent(lead)) / "roles").glob("own.*"))
    made = [a for a in orch.store.list_agents(project) if a.role.startswith("own.")]
    assert len(files) == len(made)  # a refused one leaves no file


def test_an_idle_agent_the_step_may_not_start_gets_no_work(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = begin(orch, project, monkeypatch, {"from": "roles", "roles": ["frontend"]})
    other = orch.create_agent(project, role="worker", worktree=False)
    with orch.store.connection() as conn:  # one an earlier step started
        conn.execute("UPDATE agents SET parent_id = ? WHERE id = ?", (lead, other.id))
    orch.send(other.id, "Earlier.")
    finish(orch, other)

    with pytest.raises(Exception, match="not 'worker'"):
        mcp_server.send_message(other.id, "More.")
    orch.send(other.id, "Yours.")  # the owner may write to anyone


# -- where they work --------------------------------------------------------------------------


def test_separate_worktrees_in_a_task_that_shares_one(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    sub = {"from": "roles", "roles": ["frontend"], "worktrees": "separate"}
    lead = begin(orch, project, monkeypatch, sub, team={"worktrees": "shared"})

    first = spawn(orch, role="frontend")
    runner.prepare_workspace(first, orch.project(project))
    second = spawn(orch, role="frontend")

    assert first.owns_worktree and second.owns_worktree and first.cwd != second.cwd
    assert second.base_ref == first.branch  # the task's worktree is the first one
    said = brief(orch, lead)
    assert "each worker gets its own worktree and branch" in said
    assert "Merge the branches you keep into the task's worktree" in said
    assert f"`git -C {first.cwd}`" in said

    git(first.cwd, "commit", "--allow-empty", "-m", "the task's work")
    runner.prepare_workspace(second, orch.project(project))
    assert git(second.cwd, "rev-parse", "HEAD") == git(first.cwd, "rev-parse", "HEAD")


def test_a_shared_worktree_in_a_task_of_separate_ones(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    sub = {"from": "roles_and_own", "roles": ["frontend"], "worktrees": "shared"}
    lead = begin(orch, project, monkeypatch, sub, team={"worktrees": "separate"})

    first = spawn(orch, role="frontend")
    second = make(orch)

    assert first.owns_worktree
    assert (second.cwd, second.branch) == (first.cwd, None)
    assert task_workflow.commits_refused(orch.store, second)  # the lead commits what they share
    said = brief(orch, lead)
    assert "workers share the task's worktree" in said
    assert f"`git -C {first.cwd}`" in said


# -- an agent the lead makes ------------------------------------------------------------------


def test_the_instructions_are_kept_in_the_chat(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = begin(orch, project, monkeypatch, {"from": "own"})

    made = make(orch, name="schema")

    entries, _ = record.entries(orch.store, lead)
    [note] = [entry.text for entry in entries if entry.kind == record.NOTE]
    assert note == (
        f"Step `build` made the agent `{made.id}`, with these instructions:\n\n{WRITTEN}"
    )
    finish(orch, made)
    mcp_server.send_message(made.id, "Once more.")  # its role still loads


def test_a_made_agent_has_its_makers_tools_paths_permission_and_program(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(type(providers.get("fake")), "enforces_ownership", True, raising=False)
    lead = begin(orch, project, monkeypatch, {"from": "own"}, "tools: Read, Edit\nowns: src/\n")
    with orch.store.connection() as conn:
        conn.execute("UPDATE agents SET permission = 'plan' WHERE id = ?", (lead,))
    # What a loadout file gives every other role adds nothing to it.
    (config.home() / loadout.FILENAME).write_text(
        '[default]\ntools = "default"\nmcp = "inherit"\n[lead]\ntools = "Read"\nmcp = "strict"\n'
    )

    made = make(orch)

    role = role_of(orch, made)
    held = loadout.resolve(role, orch.project(project).path)
    assert not role.lead
    assert (held.tools, held.strict_mcp) == (("Read",), True)
    assert made.owned_paths is not None and "src" in made.owned_paths
    assert made.permission == "plan"
    assert made.provider == orch.agent(lead).provider
    with pytest.raises(Exception, match="may only narrow them"):
        make(orch, owned_paths="docs/")
    with pytest.raises(Exception, match="runs on your own program"):
        orch.create_agent(project, parent_id=lead, instructions=WRITTEN, provider="codex")


def test_a_made_agent_lacks_the_capabilities_its_maker_lacks(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = begin(orch, project, monkeypatch, {"from": "own"})
    orch.set_capability("chrome", True)
    orch.set_capability("chrome", False, role="lead")
    assert "chrome" not in capabilities.resolve(orch.store, orch.agent(lead)).on

    made = make(orch)

    assert "chrome" not in capabilities.resolve(orch.store, made).on


def test_a_made_agent_is_no_lead_to_the_automatic_archive(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    begin(orch, project, monkeypatch, {"from": "own"})

    assert not archive.is_lead(orch, make(orch))


@pytest.mark.parametrize(
    "given",
    [
        loadout.Loadout(),
        loadout.Loadout(tools=(), strict_mcp=True, setting_sources=("project",), memory=True),
        loadout.Loadout(tools=("Read", "Bash"), slash_commands=False, codex_user_config=False),
    ],
)
def test_a_loadout_written_as_a_role_reads_back_the_same(given: loadout.Loadout) -> None:
    role = roles.Role(name="own.x", prompt="", loadout=loadout.written(given), made=True)
    assert loadout.resolve(role) == given
