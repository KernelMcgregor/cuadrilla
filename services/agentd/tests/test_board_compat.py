"""The task-board batch keeps what was there: the default `list_board` reply, the MCP tool
listing a lead pays for in every turn, and the actor each change is made by."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable
from typing import Any

import anyio
import pytest
from test_notifications import lead

from agentd import board, mcp_server
from agentd.service import ORCHESTRATOR_ID, Orchestrator, OrchestratorError

# Measured on master before the batch: the JSON of every tool in the listing (name,
# description, inputSchema, outputSchema), summed.
MASTER_LISTING_CHARS = 15342
# What the orchestrator (and the interactive session) sees beyond a lead, as listed:
# dispatch_board (355), and since the provider choice add_project (634), ask_project_lead
# (889) and set_project_provider (317); 1727 of them are descriptions and input schemas.
# Then remove_project (428), 364 of them its description and input schema.
ORCHESTRATOR_EXTRA_CHARS = 355 + 634 + 889 + 317 + 428
ORCHESTRATOR_TEXT_CHARS = 1730 + 364
# What every agent, a lead too, pays beyond master's listing: per tool, the new optional
# parameters (without title and default) and their words in the description; a new tool
# whole, without output schema and titles.
LEAD_EXTRA_CHARS: dict[str, int] = {}
LEAD_EXTRA_CHARS["list_board"] = 64  # P3: `live`
# 140 until the capabilities (6 left), raised by what they need beyond that (164 - 6), and
# by what withdrawing others' decisions (11), deleting a board item (258) and owned paths
# (157) need, by the messaging tools every agent gets (837), by skill routing (226) and by
# plan review (492), by memory_read, which every agent gets (363), by question cards (174),
# by forwarding a team member's question (112), by choosing a lead's workflow (101), by
# proposing memory (534), by recording the task's estimate (247), by memory provenance (118) and
# by naming agents for their job (171), and by quick actions and reading Git (2078, #785).
LEAD_EXTRA_BUDGET = 298 + 11 + 258 + 157 + 837 + 226 + 492 + 363 + 174 + 112 + 101 + 534 + 247 + 118
LEAD_EXTRA_BUDGET += 171
LEAD_EXTRA_BUDGET += 1367 + 711
LEAD_EXTRA_CHARS["request_decision"] = 64  # P5: `item`
LEAD_EXTRA_CHARS["request_decision"] += 174  # `more`: the other questions of a card
LEAD_EXTRA_CHARS["request_decision"] += 112  # `for_message`: a team question forwarded
LEAD_EXTRA_CHARS["spawn_agent"] = 6  # provider choice: the role's default
LEAD_EXTRA_CHARS["spawn_agent"] += 94  # `capabilities`, and how to add and drop one
LEAD_EXTRA_CHARS["spawn_agent"] += 157  # `owned_paths`: the paths a worker may edit
LEAD_EXTRA_CHARS["spawn_agent"] += 226  # `skills` and `skill_tags`: a sub-agent's skills
LEAD_EXTRA_CHARS["spawn_agent"] += 99  # `plan`: the worker plans first, its lead reviews
LEAD_EXTRA_CHARS["spawn_agent"] += 101  # `workflow`: a new lead's, and its default
LEAD_EXTRA_CHARS["spawn_agent"] += 171  # `purpose`, and a `name` for the job (#724)
LEAD_EXTRA_CHARS["review_plan"] = 393  # the whole tool, as listed
LEAD_EXTRA_CHARS["send_message"] = 70  # `capabilities`, and that it stays
LEAD_EXTRA_CHARS["withdraw_decision"] = 11  # whose decisions a lead withdraws
LEAD_EXTRA_CHARS["delete_board_item"] = 258  # the whole tool, as listed
LEAD_EXTRA_CHARS["propose_memory"] = 534  # the whole tool, as listed
LEAD_EXTRA_CHARS["propose_memory"] += 118  # `provenance`: where the text came from (#58)
LEAD_EXTRA_CHARS["set_task_estimate"] = 247  # the whole tool, as listed
LEAD_EXTRA_CHARS["quick_action"] = 1367  # the whole tool, as listed: ten actions in one
LEAD_EXTRA_CHARS["read_git"] = 711  # the whole tool, as listed
# The messaging tools, whole, as listed: all a worker's listing holds.
MESSAGING_CHARS = {"post_message": 514, "read_inbox": 153, "list_team": 168, "memory_read": 363}
LEAD_EXTRA_CHARS.update(MESSAGING_CHARS)
# Master's add_project and ask_project_lead as listed (560 + 712): only the orchestrator gets
# them since the provider choice (they always refused other agents). Taken off master's
# listing, not off what is new: the budget above still limits what every agent pays.
LEAD_DROPPED_CHARS = 560 + 712
ISSUE_STATUS_CHARS = 412
DESCRIBE_CHANGE_CHARS = 823  # describe_change, as listed: only to an agent with a connection (#874)
ISSUE_ACTION_CHARS = 1700  # the whole tool, as listed: eight actions in one (#875)
STEP_RESULT_CHARS = 359  # step_result, as listed: only to a step's lead, while its step
# declares results (#412)
MAKE_AGENT_CHARS = 892 + 31  # make_agent, as listed: only to a step's lead, while its step may
# make agents of its own (#414), and say what each is for (#724)
PICK_WORKFLOW_CHARS = (
    423 + 63
)  # pick_workflow, as listed: only to the lead of a chat on Auto, until
# it picks (#421)
# draw_diagram, as listed: only to a lead with Diagrams on (#788); 254 more for `description` and
# `before` (#790), with which a lead in plan mode draws and what changed is compared.
DRAW_DIAGRAM_CHARS = 654
ENV_FILE_CHARS = 800  # choose_env_file, as listed: only to a lead that picks one
DRAW_MAP_CHARS = 420  # draw_map, as listed: the same (#791)
LEAD_BASE_CHARS = MASTER_LISTING_CHARS - LEAD_DROPPED_CHARS


def seed(orch: Orchestrator, project: str) -> None:
    orch.add_board_item(project, "Login page", "with OAuth\nand tests ✓ " + "d" * 300)
    orch.add_board_item(project, "Fix CI", state="ready")
    orch.add_board_item(project, "Search " + "t" * 150, "", "in_progress", None, "orch/search")
    orch.add_board_item(project, "Ship it", "done long ago", "done")
    orch.add_board_item(project, "Ünïcode “quotes”", state="ready")


# The replies of master's list_board for `seed`, byte for byte.
GOLDEN_ALL = (
    '{"project": "demo", "counts": {"in_progress": 1, "ready": 2, "idea": 1, "done": 1},'
    ' "items": [{"id": 3, "state": "in_progress", "title": "Search '
    + "t"
    * 92
    + '\\u2026", "branch": "orch/search"}, {"id": 2, "state": "ready", "title": "Fix CI"},'
    ' {"id": 5, "state": "ready", "title": "\\u00dcn\\u00efcode \\u201cquotes\\u201d"},'
    ' {"id": 1, "state": "idea", "title": "Login page", "description": "with OAuth\\nand tests'
    " \\u2713 " + "d" * 136 + '\\u2026"}, {"id": 4, "state": "done", "title": "Ship it",'
    ' "description": "done long ago"}]}'
)
GOLDEN_READY = (
    '{"project": "demo", "counts": {"ready": 2}, "items": [{"id": 2, "state": "ready",'
    ' "title": "Fix CI"}, {"id": 5, "state": "ready", "title":'
    ' "\\u00dcn\\u00efcode \\u201cquotes\\u201d"}]}'
)
GOLDEN_FULL_SHA256 = "aced286cac1dbe7b845a6ef153c028ab7d87fbac428e104fe473d3662ef1cff7"
GOLDEN_FULL_TAIL = '"note": "26 not shown (idea 25, done 1); state= lists one state"}'


def test_the_default_list_board_reply_is_unchanged(orch: Orchestrator, repo) -> None:
    project = orch.add_project(str(repo), "demo", "fake").name
    seed(orch, project)

    assert json.dumps(mcp_server.list_board(project)) == GOLDEN_ALL
    assert json.dumps(mcp_server.list_board(project, "ready")) == GOLDEN_READY
    for n in range(40):
        orch.add_board_item(project, f"idea {n} " + "t" * 190, "d" * 4000)
    full = json.dumps(mcp_server.list_board(project))
    assert full.endswith(GOLDEN_FULL_TAIL)
    assert hashlib.sha256(full.encode()).hexdigest() == GOLDEN_FULL_SHA256


def listing() -> list[dict[str, Any]]:
    tools = anyio.run(mcp_server.server.list_tools)
    return [tool.model_dump(by_alias=True, exclude_none=True) for tool in tools]


def removed_for(agent_id: str | None, monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """The tools `main` takes away for a caller (the server is not run)."""
    removed: list[str] = []
    monkeypatch.setattr(mcp_server.server, "run", lambda *args, **kwargs: None)
    monkeypatch.setattr(mcp_server.server, "remove_tool", removed.append)
    lowlevel = mcp_server.server._lowlevel_server
    monkeypatch.setattr(lowlevel, "instructions", lowlevel.instructions)  # main may set them
    if agent_id:
        monkeypatch.setenv("ORCH_AGENT_ID", agent_id)
    else:
        monkeypatch.delenv("ORCH_AGENT_ID", raising=False)
    mcp_server.main()
    return removed


def chars(tools: list[dict[str, Any]]) -> int:
    return sum(len(json.dumps(tool)) for tool in tools)


@pytest.mark.parametrize(
    ("role", "extra"),
    [("lead", 0), ("sub-lead", 0), ("orchestrator", ORCHESTRATOR_EXTRA_CHARS)],
)
def test_the_tool_listing_costs_a_lead_only_its_budget(
    orch: Orchestrator, project: str, role: str, extra: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    caller = ORCHESTRATOR_ID
    if role != "orchestrator":
        caller = lead(orch, project)
        if role == "sub-lead":
            caller = lead(orch, project, "sub", parent=caller)
    removed = removed_for(caller, monkeypatch)
    seen = [tool for tool in listing() if tool["name"] not in removed]
    lead_extra = sum(LEAD_EXTRA_CHARS.values())
    assert lead_extra <= LEAD_EXTRA_BUDGET
    assert chars(seen) <= LEAD_BASE_CHARS + lead_extra + extra
    if not extra:
        assert chars(seen) == LEAD_BASE_CHARS + lead_extra
        assert removed == [
            *mcp_server.ORCHESTRATOR_TOOLS, mcp_server.STEP_TOOL, mcp_server.MAKE_TOOL,
            mcp_server.PICK_TOOL, mcp_server.DRAW_TOOL, mcp_server.MAP_TOOL, mcp_server.ENV_TOOL,
            mcp_server.DESCRIBE_CHANGE, *mcp_server.ISSUE_TOOLS,
        ]  # fmt: skip
        # Listed only to a lead that picks its chat's env file.
        (env,) = [tool for tool in listing() if tool["name"] == mcp_server.ENV_TOOL]
        assert len(json.dumps(env)) <= ENV_FILE_CHARS
        # Listed only to a lead whose turns have Diagrams.
        (draw,) = [tool for tool in listing() if tool["name"] == mcp_server.DRAW_TOOL]
        assert len(json.dumps(draw)) <= DRAW_DIAGRAM_CHARS
        (draw,) = [tool for tool in listing() if tool["name"] == mcp_server.MAP_TOOL]
        assert len(json.dumps(draw)) <= DRAW_MAP_CHARS
        # Listed only to an agent with a connection.
        (say,) = [tool for tool in listing() if tool["name"] == mcp_server.DESCRIBE_CHANGE]
        assert len(json.dumps(say)) <= DESCRIBE_CHANGE_CHARS
        # Listed only to a lead of the desktop app's service, on top of its budget.
        (status,) = [tool for tool in listing() if tool["name"] == "set_issue_status"]
        assert len(json.dumps(status)) <= ISSUE_STATUS_CHARS
        (issue,) = [tool for tool in listing() if tool["name"] == "issue_action"]
        assert len(json.dumps(issue)) <= ISSUE_ACTION_CHARS
        # Listed only to the lead of a workflow step that declares results.
        (result,) = [tool for tool in listing() if tool["name"] == mcp_server.STEP_TOOL]
        assert len(json.dumps(result)) <= STEP_RESULT_CHARS
        # Listed only to the lead of a workflow step that may make agents of its own.
        (make,) = [tool for tool in listing() if tool["name"] == mcp_server.MAKE_TOOL]
        assert len(json.dumps(make)) <= MAKE_AGENT_CHARS
        # Listed only to the lead of a chat on Auto, until it picks its workflow.
        (pick,) = [tool for tool in listing() if tool["name"] == mcp_server.PICK_TOOL]
        assert len(json.dumps(pick)) <= PICK_WORKFLOW_CHARS
    else:
        assert removed == [
            mcp_server.STEP_TOOL, mcp_server.MAKE_TOOL, mcp_server.PICK_TOOL, mcp_server.DRAW_TOOL,
            mcp_server.MAP_TOOL, mcp_server.ENV_TOOL, *mcp_server.LEAD_TOOLS,
            mcp_server.DESCRIBE_CHANGE, *mcp_server.ISSUE_TOOLS,
        ]  # fmt: skip
        only = [tool for tool in seen if tool["name"] in mcp_server.ORCHESTRATOR_TOOLS]
        text = sum(len(t["description"]) + len(json.dumps(t["inputSchema"])) for t in only)
        listed = [tool for tool in only if tool["name"] in ("dispatch_board", "remove_project")]
        assert text <= ORCHESTRATOR_TEXT_CHARS and all("outputSchema" not in t for t in listed)


def test_a_worker_pays_only_for_the_messaging_tools(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    worker = orch.create_agent(project, name="w", worktree=False, parent_id=lead(orch, project))
    removed = removed_for(worker.id, monkeypatch)
    seen = [tool for tool in listing() if tool["name"] not in removed]

    assert {tool["name"] for tool in seen} == set(mcp_server.MESSAGING_TOOLS)
    assert {tool["name"]: len(json.dumps(tool)) for tool in seen} == MESSAGING_CHARS
    assert all("outputSchema" not in tool for tool in seen)


def test_the_interactive_session_sees_what_the_orchestrator_sees(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert removed_for(None, monkeypatch) == removed_for("orchestrator", monkeypatch)


# -- who makes a change --------------------------------------------------------


@pytest.fixture
def actors(monkeypatch: pytest.MonkeyPatch) -> list[board.Actor]:
    """The actor of every board.add/update call, in order."""
    seen: list[board.Actor] = []
    for name in ("add", "update"):
        original = getattr(board, name)

        def spy(*args: Any, original: Callable = original, **kwargs: Any) -> Any:
            seen.append(kwargs.get("actor", args[-1]))
            return original(*args, **kwargs)

        monkeypatch.setattr(board, name, spy)
    return seen


def test_the_owner_and_agents_are_told_apart(
    orch: Orchestrator, project: str, actors: list[board.Actor], monkeypatch: pytest.MonkeyPatch
) -> None:
    item = orch.add_board_item(project, "by the owner")
    orch.update_board_item(item.id, {"state": "ready"})
    lead_id = lead(orch, project)
    monkeypatch.setenv("ORCH_AGENT_ID", lead_id)
    added = mcp_server.add_board_item(project, "by the lead")
    mcp_server.update_board_item(added["id"], state="done")
    monkeypatch.delenv("ORCH_AGENT_ID")
    mcp_server.update_board_item(added["id"], title="by the chat session")

    agent = board.Actor(board.AGENT_KIND, lead_id)
    chat = board.Actor(board.AGENT_KIND, None)
    assert actors == [board.OWNER, board.OWNER, agent, agent, chat]
    assert board.Actor("owner", None) == board.OWNER


@pytest.fixture
def hooks(monkeypatch: pytest.MonkeyPatch) -> list[tuple]:
    """The calls of board.record, record_gap and link_run, in order (they keep nothing)."""
    monkeypatch.setattr(Orchestrator, "_launch", lambda self, run: None)
    seen: list[tuple] = []

    def record(conn, item_id, actor, action, changes, stamp, run_id=None) -> None:
        assert actor == board.OWNER and stamp
        seen.append((item_id, action, changes, run_id))

    monkeypatch.setattr(board, "record", record)
    monkeypatch.setattr(board, "record_gap", lambda conn, *args: seen.append(("gap", *args)))
    monkeypatch.setattr(board, "link_run", lambda conn, *args: seen.append(("run", *args)))
    return seen


def test_every_change_reaches_the_record_hook(
    orch: Orchestrator, project: str, hooks: list[tuple]
) -> None:
    first = orch.add_board_item(project, "first", "d")
    added = orch.add_board_item(project, "second")
    second = added.id
    orch.update_board_item(first.id, {"description": "e", "title": "1st"})
    edited = orch.board_item(first.id).updated_at
    orch.update_board_item(first.id, {"state": "ready"})
    readied = orch.board_item(first.id).updated_at
    orch.update_board_item(second, {"state": "ready"})
    second_readied = orch.board_item(second).updated_at
    orch.move_board_item(second, "up")
    orch.move_board_item(second, "up")  # at the top already: no change
    result = orch.dispatch_board(project, [first.id])
    lead_id, run_id = result["agent_id"], result["run_id"]
    stamp = orch.board_item(first.id).updated_at

    assert hooks == [
        (first.id, "add", {"state": [None, "idea"]}, None),
        (second, "add", {"state": [None, "idea"]}, None),
        ("gap", first.id, first.updated_at),
        (first.id, "edit", {"title": ["first", "1st"], "description": "changed"}, None),
        ("gap", first.id, edited),
        (first.id, "state", {"state": ["idea", "ready"]}, None),
        ("gap", second, added.updated_at),
        (second, "state", {"state": ["idea", "ready"]}, None),
        ("gap", second, second_readied),
        (second, "move", {"position": [1, 0]}, None),
        ("gap", first.id, readied),
        (first.id, "dispatch", {"state": ["ready", "in_progress"], "agent_id": [None, lead_id]}, None),
        ("run", [first.id], stamp, run_id),
    ]  # fmt: skip


def test_a_change_that_changes_nothing_writes_nothing(
    orch: Orchestrator, project: str, hooks: list[tuple]
) -> None:
    item = orch.add_board_item(project, "same", "text", state="ready")
    hooks.clear()

    same = orch.update_board_item(
        item.id, {"title": "same", "description": "text", "state": "ready"}
    )

    assert same == item and hooks == []
    assert orch.update_board_item(item.id, {"agent_id": "", "branch": ""}) == item


def test_a_failed_dispatch_records_its_restore(
    orch: Orchestrator, project: str, hooks: list[tuple], monkeypatch: pytest.MonkeyPatch
) -> None:
    item = orch.add_board_item(project, "x", state="ready")
    lead_id = lead(orch, project)
    hooks.clear()

    def broken(*args: Any, **kwargs: Any) -> None:
        raise RuntimeError("cannot send")

    monkeypatch.setattr(orch, "send", broken)
    with pytest.raises(RuntimeError, match="cannot send"):
        orch.dispatch_board(project)

    claimed = {"state": ["ready", "in_progress"], "agent_id": [None, lead_id]}
    restored = {"state": ["in_progress", "ready"], "agent_id": [lead_id, None]}
    assert hooks == [
        ("gap", item.id, item.updated_at),
        (item.id, "dispatch", claimed, None),
        (item.id, "restore", restored, None),
    ]
    assert orch.board_item(item.id) == item  # as it was, updated_at too


def test_an_agents_dispatch_comes_from_that_agent(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(Orchestrator, "_launch", lambda self, run: None)
    orch.add_board_item(project, "x", state="ready")
    old_lead = lead(orch, project)  # made before the orchestrator agent: adopted
    orch.orchestrator()

    actor = board.Actor(board.AGENT_KIND, ORCHESTRATOR_ID)
    result = orch.dispatch_board(project, actor=actor)

    assert result["agent_id"] == old_lead
    assert orch.agent(old_lead).parent_id == ORCHESTRATOR_ID
    assert orch.store.meta(result["run_id"]).sender == ORCHESTRATOR_ID
    assert "dispatched by orchestrator:" in orch.store.runs_of(old_lead)[0].prompt


@pytest.mark.parametrize("item_id", [2**63, -(2**63) - 1, 10**30])
def test_an_id_beyond_sqlites_range_is_an_unknown_item(
    orch: Orchestrator, project: str, item_id: int
) -> None:
    for call in (
        lambda: orch.board_item(item_id),
        lambda: orch.update_board_item(item_id, {"title": "x"}),
        lambda: orch.move_board_item(item_id, "up"),
    ):
        with pytest.raises(OrchestratorError, match=f"no board item #{item_id}"):
            call()
