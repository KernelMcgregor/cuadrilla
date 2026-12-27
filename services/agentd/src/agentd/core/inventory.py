"""What shapes the agents of a project, as the IDE's Skills and tools shows it: the files each
harness reads (inventory.py), with cuadrilla's own roles and the MCP servers added in it. Read
from the disk each time and never stored, so a file added outside the app is there too. The
facade binds inventory and skill_text."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Protocol

from .. import capabilities, skill_routing, skills
from .. import inventory as files
from ..errors import OrchestratorError
from ..models import Project
from .folders import repositories

ROLE = ("name", "origin", "file", "description", "tools", "skills", "used_by")


class Facade(Protocol):
    def project(self, name: str) -> Project: ...

    def role_list(self, project: str | None) -> dict[str, Any]: ...

    def mcp_list(self, project: str | None = None) -> list[dict[str, Any]]: ...


def inventory(orch: Facade, project: str) -> dict[str, Any]:
    """{project, harnesses, skills, instructions, hooks, mcp_servers, tools, roles, warnings,
    problems} (docs/configuration.md#what-shapes-a-projects-agents)."""
    found = orch.project(project)
    listing = _files(found)
    named = skill_routing.routable(skills.scan(Path(found.path)))
    for row in listing["skills"]:
        row["routable"] = row["name"] in named
    roles = orch.role_list(found.name)
    listing["mcp_servers"] += [_server(entry) for entry in orch.mcp_list(found.name)]
    listing["problems"] += [{"file": None, "reason": reason} for reason in roles["problems"]]
    return {
        "project": found.name,
        **listing,
        "roles": [{key: role[key] for key in ROLE} for role in roles["roles"]],
    }


def skill_text(orch: Facade, project: str, path: str) -> dict[str, str]:
    """{text}: what a skill of the listing says, below its frontmatter. `path` is its row's; no
    other file is read."""
    if all(row["path"] != path for row in _files(orch.project(project))["skills"]):
        raise OrchestratorError(f"no skill of {project} at {path}")
    try:
        return {"text": files.skill_body(Path(path))}
    except (OSError, ValueError) as exc:
        raise OrchestratorError(f"the skill can't be read: {exc}") from None


def _files(found: Project) -> dict[str, Any]:
    return files.read(Path(found.path), [Path(repo["path"] or "") for repo in repositories(found)])


def _server(entry: dict[str, Any]) -> dict[str, Any]:
    """A server added in cuadrilla; `on`: for the project, whatever a role or an agent sets."""
    shown = entry["definition"]
    levels = (entry["project"], entry["global"], entry["name"] in capabilities.DEFAULT_ON)
    return files.server_row(
        entry["server"],
        entry["transport"],
        shown.get("command") or shown.get("url") or "",
        env=shown.get("env", {}),
        headers=shown.get("headers", {}),
        tools=entry["tools"],
        on=next(level for level in levels if level is not None),
        at={
            "source": {"kind": "app"},
            "file": None,
            "path": None,
            "harnesses": entry["providers"],
        },
    )
