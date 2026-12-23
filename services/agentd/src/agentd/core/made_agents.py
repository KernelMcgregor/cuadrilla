"""The agents a step's lead makes itself (docs/workflows.md#sub-agents): instructions it writes
take the place of a saved role.

The instructions become a role of the agent's own in the task folder, `roles/<role>.md`, and a
line of the chat's record. The role holds what its maker has at that moment, so the agent never
gets more: the maker's tools and the rest of its loadout (loadout.py reads no other file for such
a role), its owned paths, permission and program, and none of the capabilities it lacks. It is no
lead. A guard rail like the others, not a sandbox: agents run as the owner.
"""

from __future__ import annotations

import json
from dataclasses import replace

from .. import capabilities, loadout, record, roles, step_team, task_workflow, workflows
from ..errors import OrchestratorError
from ..models import Agent, Project
from ..redact import redact
from ..store import Store

INSTRUCTIONS_CHARS = 20_000  # the most an agent's written instructions may have


def role_for(
    store: Store, maker: Agent, project: Project, role: str, provider: str | None, text: str
) -> roles.Role:
    """The role of an agent that `maker` makes with the instructions `text` (named once its agent
    has an id: `add`). `role` and `provider`: what the spawn asked for. Raises
    OrchestratorError."""
    if role != task_workflow.BASE_ROLE:
        raise OrchestratorError("an agent has a saved role or instructions of its own, not both")
    if not text.strip():
        raise OrchestratorError("the agent's `instructions` are empty: write what it is to do")
    if len(text) > INSTRUCTIONS_CHARS:
        raise OrchestratorError(
            f"the agent's `instructions` have {len(text)} characters, of at most"
            f" {INSTRUCTIONS_CHARS}: put the rest in a file it can read"
        )
    if provider and provider != maker.provider:
        raise OrchestratorError(
            f"an agent you make runs on your own program, {maker.provider}, not {provider}: it"
            " may do no more than you"
        )
    try:
        own = task_workflow.role_of(store, maker, project.path)
        held = loadout.resolve(own, project.path)
        workflow = task_workflow.workflow_of(store, maker)
    except (KeyError, roles.RoleFileError, loadout.LoadoutError, workflows.WorkflowError) as exc:
        raise OrchestratorError(str(exc.args[0])) from None
    base = roles.load(task_workflow.BASE_ROLE, project.path)
    worker = workflow.roles.get(task_workflow.BASE_ROLE, {}) if workflow else {}
    return roles.Role(
        name="",
        prompt=text.strip(),
        description=f"Made by {maker.id}",
        provider=maker.provider,
        model=worker.get("model"),
        effort=worker.get("effort"),
        advisor=worker.get("advisor"),
        # A lead's memory is its own; its agents hand candidates over in their results.
        loadout=loadout.written(replace(held, memory=False)),
        output_schema=base.output_schema,
        owns=json.loads(maker.owned_paths) if maker.owned_paths else own.owns,
        workflow=workflow.name if workflow else None,
    )


def lacking(store: Store, maker: Agent) -> dict[str, bool]:
    """The capabilities turned off for an agent the maker makes: those it does not have itself,
    and those the owner turned off for the `worker` role, whose place the agent takes."""
    items = capabilities.resolve(store, maker).items
    off = {item.name for item in items if item.state == capabilities.OFF or item.final}
    worker = capabilities.role_values(store, maker.project, task_workflow.BASE_ROLE)
    return dict.fromkeys(off | {name for name, (on, _) in worker.items() if not on}, False)


def add(store: Store, maker: Agent, agent: Agent, role: roles.Role) -> Agent:
    """Store the new agent with its role's file and its instructions in the chat. Raises
    sqlite3.IntegrityError when its id was taken meanwhile, and ValueError when another agent took
    its place in the step (task_workflow.check_room), with nothing kept."""
    lead = task_workflow.lead_of(store, maker)
    head = task_workflow.team_head(store, maker)
    sub = step_team.current(store, head.id) if head else None
    assert lead is not None and sub is not None  # task_workflow.check_team let it through
    agent = replace(agent, role=roles.made_name(sub.step, agent.id))
    folder = task_workflow.task_dir(lead) / "roles"
    path = folder / f"{agent.role}.md"
    folder.mkdir(parents=True, exist_ok=True)
    text = task_workflow.render(role, {}, role.workflow or task_workflow.DEFAULT)
    path.write_text(text, encoding="utf-8")
    note = f"Step `{sub.step}` made the agent `{agent.id}`, with these instructions:\n\n"
    try:
        with store.transaction() as conn:
            task_workflow.check_room(store, maker)
            added = store.insert_agent(conn, agent)
            record.chat_note(conn, lead.id, note + redact(role.prompt))
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    return added
