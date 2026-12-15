"""A task's workflow at run time (docs/workflows.md#at-run-time).

A task is a lead's team: the lead and the agents below it, up to the next lead. Its workflow
is the one recorded on the lead (`agents.workflow`), the built-in `default` when none is.
At the task's start the workflow's roles are written into the task folder,
`<lead cwd>/.agents/tasks/<lead id>/roles/<role>.md`, and the task's agents load their role
from there first (roles.load), so the workflow sets their model, effort, advisor, tools and
skills. A role file that is already there is kept: an edit to it sticks.
"""

from __future__ import annotations

from pathlib import Path

from . import roles, workflows
from .models import Agent
from .store import Store

DEFAULT = "default"
BASE_ROLE = "worker"  # what a role only the workflow names (`hard-worker`) is based on


def is_lead(store: Store, agent: Agent) -> bool:
    """Whether the agent's role is a lead's; an unreadable role is not."""
    project = store.get_project(agent.project) if agent.project else None
    try:
        return roles.load(agent.role, project.path if project else None).lead
    except KeyError, ValueError, OSError, roles.SchemaError:  # fail closed
        return False


def lead_of(store: Store, agent: Agent) -> Agent | None:
    """The lead of the agent's task: the agent itself when it is a lead, else the nearest
    lead above it in its project (None: it is in no task). Unlike access.team_lead, which
    the message bus uses, it stops at the project: the orchestrator above is no task's lead."""
    seen: set[str] = set()
    current: Agent | None = agent
    while current and current.project == agent.project and current.id not in seen:
        if is_lead(store, current):
            return current
        seen.add(current.id)
        current = store.get_agent(current.parent_id) if current.parent_id else None
    return None


def workflow_name(store: Store, agent: Agent) -> str | None:
    """The name of the agent's task's workflow; None: the agent is in no task."""
    lead = lead_of(store, agent) if agent.project else None
    return (lead.workflow or DEFAULT) if lead else None


def roles_dir(store: Store, agent: Agent) -> Path | None:
    """The task folder's roles directory; None: the agent is in no task."""
    lead = lead_of(store, agent) if agent.project else None
    return Path(lead.cwd) / ".agents" / "tasks" / lead.id / "roles" if lead else None


def role_of(store: Store, agent: Agent, project_path: str | None) -> roles.Role:
    """The agent's role, from its task's roles first. Raises KeyError for an unknown one."""
    return roles.load(agent.role, project_path, roles_dir(store, agent))


def generate(workflow: workflows.Workflow, folder: Path, project_path: str | None) -> list[Path]:
    """Write the workflow's roles that are not in `folder` yet; return the files written.
    Raises KeyError when a role's base role is unknown."""
    written = []
    for name, spec in workflow.roles.items():
        path = folder / f"{name}.md"
        if path.exists():
            continue
        try:
            base = roles.load(name, project_path)
        except KeyError:
            base = roles.load(BASE_ROLE, project_path)
        folder.mkdir(parents=True, exist_ok=True)
        path.write_text(render(base, spec, workflow.name), encoding="utf-8")
        written.append(path)
    return written


def render(base: roles.Role, spec: dict, workflow_name: str) -> str:
    """A role file: the base role with the workflow role's values in its front matter."""
    meta = {
        "description": base.description,
        "lead": "true" if base.lead else None,
        "worktree": None if base.worktree else "false",
        "provider": base.provider,
        "model": spec.get("model", base.model),
        "effort": spec.get("effort", base.effort),
        "advisor": spec.get("advisor", base.advisor),
        **base.loadout,
        "skills": ",".join(spec.get("skills", base.skills)) or None,
        "output_schema": base.output_schema or "none",
        "workflow": workflow_name,
    }
    if "tools" in spec:
        meta["tools"] = ",".join(spec["tools"])
    header = "\n".join(f"{key}: {value}" for key, value in meta.items() if value is not None)
    return f"---\n{header}\n---\n{base.prompt}\n"
