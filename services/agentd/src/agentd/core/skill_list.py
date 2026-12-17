"""The skill registry as the IDE's Skills panel shows it: a project's skills (skills.scan, read
fresh and not written to registry.json), the ones that could not be read, and each skill's
usage in the project: how many of its agents it was routed to (agents.skills), and how many
times its agents invoked it (`skill` events). The facade binds skill_list."""

from __future__ import annotations

import json
from collections import Counter
from dataclasses import asdict
from pathlib import Path
from typing import Any, Protocol

from .. import skills
from ..models import Project
from ..store import Store


class Facade(Protocol):
    store: Store

    def project(self, name: str) -> Project: ...


def skill_list(orch: Facade, project: str) -> dict[str, Any]:
    """{project, skills: [each registry entry with its `usage`], problems}."""
    found = orch.project(project)
    registry = skills.scan(Path(found.path))
    routed: Counter[str] = Counter()
    for agent in orch.store.list_agents(found.name):
        # NULL: no routing, the agent sees every skill; that is not counted as routed.
        if agent.skills:
            routed.update(set(json.loads(agent.skills)))
    invoked = orch.store.skill_invocations(found.name)
    rows = [
        {
            **asdict(skill),
            "usage": {"routed": routed[skill.name], "invoked": invoked.get(skill.name, 0)},
        }
        for skill in registry.skills
    ]
    return {
        "project": found.name,
        "skills": rows,
        "problems": [asdict(problem) for problem in registry.problems],
    }
