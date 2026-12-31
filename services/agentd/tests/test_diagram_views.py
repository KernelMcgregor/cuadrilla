"""What the desktop app shows of the drawn diagrams (core/diagram_views.py): a chat's and the
project's map, listed and as pages. The program is test_diagrams' stand-in."""

# ruff: noqa: F811  (the fixtures of test_diagrams, asked for by name)

from __future__ import annotations

import json
from pathlib import Path

import pytest
from starlette.testclient import TestClient
from test_diagrams import bin_, calls, lead, orch, project, release  # noqa: F401

from agentd import diagrams
from agentd.core import diagram_views
from agentd.errors import OrchestratorError
from agentd.service import Orchestrator
from agentd.web.app import app

PLAN = {
    "schema_version": 1,
    "diagram_type": "architecture",
    "meta": {"title": "Discount codes"},
    "components": [
        {"id": "shop", "label": "Checkout", "sublabel": "src/shop.ts", "change": "modified"},
        {"id": "codes", "label": "Codes", "detail": "one row each", "change": "added"},
        {"id": "stray", "label": 7, "change": "exploded"},
        "not a part",
    ],
    "boundaries": [{"label": "api", "wraps": ["codes", 3]}, {"label": "lost"}],
    "connections": [{"from": "shop", "to": "codes", "label": "POST /orders", "change": "added"}],
}


@pytest.fixture
def client() -> TestClient:
    return TestClient(app, base_url="http://localhost")


def draw(orch: Orchestrator, agent, description: dict, file: str = "plan.json") -> None:
    path = Path(agent.cwd) / file
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(description))
    orch.draw_diagram(agent.id, file)


def describe(orch: Orchestrator, project: str, name: str, description: object) -> Path:
    path = Path(orch.project(project).path) / ".knowledge" / "map" / f"{name}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(description))
    return path


def test_a_chats_diagrams_are_listed_with_their_parts_and_links(
    client: TestClient,
    orch: Orchestrator,
    lead,
) -> None:
    assert client.get(f"/api/agents/{lead.id}/diagrams").json() == {"diagrams": []}
    draw(orch, lead, PLAN, ".agents/tasks/x/plan.json")

    (found,) = client.get(f"/api/agents/{lead.id}/diagrams").json()["diagrams"]

    assert (found["name"], found["title"]) == ("plan", "Discount codes")
    assert found["file"] == ".agents/tasks/x/plan.json"
    shop, codes, stray = found["parts"]
    assert shop["change"] == "modified" and shop["group"] is None
    assert codes["group"] == "api" and codes["detail"] == "one row each"
    assert stray["label"] == "stray" and stray["change"] is None
    (link,) = found["links"]
    assert (link["from"], link["to"], link["to_group"]) == ("Checkout", "Codes", "api")


def test_a_chat_says_when_its_last_diagram_was_drawn(
    orch: Orchestrator, lead, project: str
) -> None:
    orch.store.set_title(lead.id, "Discount codes")

    def stamp() -> str | None:
        return next(chat["diagrams"] for chat in orch.chat_list(project))

    assert stamp() is None
    draw(orch, lead, PLAN)
    assert stamp() == orch.chat_diagrams(lead.id)[0]["drawn_at"]


def test_a_chats_page_is_found_by_name_only(
    client: TestClient,
    orch: Orchestrator,
    lead,
) -> None:
    draw(orch, lead, PLAN)

    page = client.get(f"/api/agents/{lead.id}/diagrams/plan").json()["page"]

    assert Path(page).read_text() == "<h1>Discount codes</h1>"
    for name in ("delta", "..", "../plan", "*"):
        with pytest.raises(OrchestratorError, match="no diagram"):
            orch.chat_diagram_page(lead.id, name)


def test_another_sites_page_reads_none_of_it(client: TestClient, lead, project: str) -> None:
    for path in (f"/api/agents/{lead.id}/diagrams", f"/api/projects/{project}/map"):
        answer = client.get(path, headers={"sec-fetch-site": "cross-site"})
        assert answer.status_code == 403


def test_the_map_is_drawn_when_asked_and_again_once_it_changed(
    client: TestClient,
    orch: Orchestrator,
    lead,
    project: str,
    bin_: Path,
) -> None:
    describe(orch, project, "architecture", PLAN)
    describe(orch, project, "notes", {"not": "a diagram"})
    listed = client.get(f"/api/projects/{project}/map").json()["diagrams"]
    assert [each["name"] for each in listed] == ["architecture"]
    assert listed[0]["file"] == ".knowledge/map/architecture.json"

    first = Path(orch.project_map_page(project, "architecture")["page"])
    assert orch.project_map_page(project, "architecture")["page"] == str(first)
    assert len(calls(bin_)) == 1

    describe(orch, project, "architecture", {**PLAN, "meta": {"title": "Newer"}})
    second = Path(client.get(f"/api/projects/{project}/map/architecture").json()["page"])
    assert second.read_text() == "<h1>Newer</h1>"
    assert not first.exists()


def test_the_state_says_when_the_map_changed(
    client: TestClient,
    orch: Orchestrator,
    project: str,
) -> None:
    def stamp() -> str | None:
        return client.get("/api/state").json()["projects"][0]["map"]

    assert stamp() is None
    describe(orch, project, "architecture", PLAN)
    assert stamp() is not None


def test_the_map_installs_nothing(orch: Orchestrator, project: str) -> None:
    describe(orch, project, "architecture", PLAN)

    with pytest.raises(OrchestratorError, match="Turn on Diagrams"):
        orch.project_map_page(project, "architecture")
    assert not diagrams.installed()


def test_a_map_that_leads_out_of_the_project_is_not_read(
    orch: Orchestrator,
    project: str,
    tmp_path: Path,
) -> None:
    outside = tmp_path / "outside.json"
    outside.write_text(json.dumps(PLAN))
    describe(orch, project, "architecture", PLAN).unlink()
    link = Path(orch.project(project).path) / ".knowledge" / "map" / "architecture.json"
    link.symlink_to(outside)

    assert orch.project_map(project) == []
    assert diagram_views.map_drawn_at(orch.project(project)) is None


def test_removing_a_project_removes_its_map_pages(
    orch: Orchestrator,
    lead,
    project: str,
) -> None:
    describe(orch, project, "architecture", PLAN)
    page = Path(orch.project_map_page(project, "architecture")["page"])
    orch.archive(lead.id)

    orch.remove_project(project, [lead.id])

    assert not page.exists()
