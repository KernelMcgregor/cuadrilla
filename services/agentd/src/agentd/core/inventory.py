"""What shapes the agents of a project, as the IDE's Skills and tools shows it: the files each
harness reads (inventory.py), with cuadrilla's own roles and the MCP servers added in it. Read
from the disk each time and never stored, so a file added outside the app is there too. The
facade binds inventory and instruction_text."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Protocol

from .. import (
    automation,
    capabilities,
    connection_access,
    diagrams,
    skill_lines,
    skill_routing,
    skills,
)
from .. import inventory as files
from ..errors import OrchestratorError
from ..models import Project
from ..redact import redact
from ..store import Store
from . import grants
from .folders import repositories

ROLE = ("name", "origin", "file", "description", "tools", "skills", "used_by")


class Facade(Protocol):
    store: Store

    def project(self, name: str) -> Project: ...

    def role_list(self, project: str | None) -> dict[str, Any]: ...

    def mcp_list(self, project: str | None = None) -> list[dict[str, Any]]: ...


def inventory(orch: Facade, project: str) -> dict[str, Any]:
    """{project, harnesses, skills, instructions, hooks, mcp_servers, tools, roles, warnings,
    problems} (docs/configuration.md#what-shapes-a-projects-agents)."""
    found = orch.project(project)
    listing = listed(found, orch.store)
    named = skill_routing.routable(skills.scan(Path(found.path)))
    for row in listing["skills"]:
        row["routable"] = row["name"] in named
    roles = orch.role_list(found.name)
    listing["mcp_servers"] += [_server(entry) for entry in orch.mcp_list(found.name)]
    listing["problems"] += [{"file": None, "reason": reason} for reason in roles["problems"]]
    # Where a skill wins over the project's automation profile; not where the owner settled it.
    listing["warnings"][:0] = [
        {
            "kind": "profile",
            "name": each.said.skill,
            "files": [each.said.file],
            "dial": each.said.dial,
            "value": each.said.value,
            "profile": each.profile,
        }
        for each in automation.resolve(orch.store, found.name).conflicts
        if not each.profile_wins
    ]
    # Where a skill would have a connection used without asking, which has no effect.
    names = connection_access.added(orch.store)
    for said in skill_lines.loosening(found, names) if names else ():
        if not _holds(orch.store, found.name, said):
            continue
        listing["warnings"].append(
            {
                "kind": "connection",
                "name": said.skill,
                "files": [said.file],
                "connection": said.connection,
                "line": said.line,
            }
        )
    return {
        "project": found.name,
        **listing,
        "roles": [{key: role[key] for key in ROLE} for role in roles["roles"]],
    }


def _holds(store: Store, project: str, said: skill_lines.Loosens) -> bool:
    """Whether what the owner set holds back what the skill would have."""
    if said.connection is None:
        return True
    if said.tool and connection_access.reads(store, said.connection, said.tool):
        return False
    found = connection_access.find(store, said.connection, project)
    return found is not None and found.access != connection_access.ALLOW


def instruction_text(orch: Facade, project: str, path: str) -> dict[str, str]:
    """{text}: a listed instruction file's, without tokens of known formats. No other file is
    read."""
    rows = listed(orch.project(project), orch.store)["instructions"]
    if all(row["path"] != path for row in rows):
        raise OrchestratorError(f"no instruction file of {project} at {path}")
    try:
        return {"text": redact(Path(path).read_text(encoding="utf-8"))}
    except (OSError, ValueError) as exc:
        raise OrchestratorError(f"the file can't be read: {exc}") from None


def listed(found: Project, store: Store) -> dict[str, Any]:
    """The listing of the project's files. A skill's `editable`: it is the project's own, and no
    link leads it out of the project (core/skill_editor.py). A capability's own skill is listed while
    it is on for the project."""
    roots = [Path(found.path), *(Path(repo["path"] or "") for repo in repositories(found))]
    listing = files.read(roots[0], roots[1:])
    homes = [root.resolve() for root in roots]
    for row in listing["skills"]:
        real = Path(row["path"]).resolve()
        row["editable"] = row["source"]["kind"] == "repo" and any(map(real.is_relative_to, homes))
    if _on(store, found, diagrams.NAME):
        listing["skills"].append(_diagrams([each["id"] for each in listing["harnesses"]]))
    return listing


def _on(store: Store, project: Project, name: str) -> bool:
    """Whether the capability is on for the project, whatever a role or an agent sets."""
    own = capabilities.flags(store.get_settings(project.name).get(capabilities.SETTING))
    return own.get(name, grants.set_globally(store, name))


def _diagrams(harnesses: list[str]) -> dict[str, Any]:
    """The skill of the Diagrams capability, which the app gives to leads: only read."""
    path = skill_routing.built_in_dir() / diagrams.SKILL / skills.SKILL_FILE
    file = f"{diagrams.SKILL}/{skills.SKILL_FILE}"
    return {
        "name": diagrams.SKILL,
        "description": skills.frontmatter(path)["description"],
        "source": {"kind": "app"},
        "file": file,
        "path": str(path),
        "files": [file],
        "harnesses": [id for id in harnesses if id in capabilities.DIAGRAMS.providers],
        "editable": False,
    }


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
