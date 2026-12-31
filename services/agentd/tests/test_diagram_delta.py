# ruff: noqa: F811  (the fixtures of the other tests, imported, are parameters here)
"""A lead that draws its plan and what the chat changed (diagram_lines.py, core/diagram_delta.py,
docs/capabilities.md#diagrams-diagrams): when its brief asks for them, the files in the task folder,
and the comparison, held against real Git diffs. The program is test_diagrams' stand-in."""

from __future__ import annotations

import json
import os
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from starlette.testclient import TestClient
from test_chat_repos import commit, folder  # noqa: F401  (fixtures)
from test_chat_repos_steps import workspace
from test_diagrams import put_node, release  # noqa: F401  (fixtures)
from test_step_blocks import (  # noqa: F401  (fixtures)
    SHARED,
    agent,
    answer,
    brief,
    committed,
    flow,
    git,
    identity,
    tree,
)
from test_step_runner import end_turn, launched, start  # noqa: F401  (turns are never run)

from agentd import capabilities, config, diagrams, plan_first, plans
from agentd.core import diagram_delta, diagram_views
from agentd.errors import OrchestratorError
from agentd.service import Orchestrator
from agentd.web.app import app

GATE = {"id": "approve", "gate": {"ask": "Go on?"}}
BLOCK = {"id": "both", "parallel": {"steps": [agent("api"), agent("web")]}}
OF_PLAN, OF_DELTA = "- Diagram of the plan", "- Diagram of what changed"


@pytest.fixture(autouse=True)
def on(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, release: Path) -> SimpleNamespace:
    """Diagrams is on for every agent, and the stand-in is on the PATH beside Git."""
    folder = tmp_path / "node-bin"
    folder.mkdir()
    put_node(folder)
    monkeypatch.setenv("PATH", f"{folder}{os.pathsep}{os.environ['PATH']}")
    resolution = SimpleNamespace(on=["diagrams"])
    monkeypatch.setattr(capabilities, "resolve", lambda store, agent: resolution)
    return resolution


def part(id_: str, col: int = 0, **more: Any) -> dict[str, Any]:
    return {"id": id_, "label": id_.title(), "row": 0, "col": col, **more}


def link(source: str, target: str, **more: Any) -> dict[str, Any]:
    return {"id": f"{source}-{target}", "from": source, "to": target, **more}


def described(
    *parts: dict[str, Any], links: tuple[dict[str, Any], ...] = (), **frames: list[str]
) -> dict[str, Any]:
    return {
        "schema_version": 1,
        "diagram_type": "architecture",
        "meta": {"title": "Login"},
        "components": list(parts),
        "connections": list(links),
        "boundaries": [
            {"kind": "region", "label": name, "wraps": ids} for name, ids in frames.items()
        ],
    }


def changes(description: dict[str, Any], name: str = "components") -> dict[str, str | None]:
    return {each["id"]: each.get("change") for each in description[name]}


# -- the comparison -------------------------------------------------------------------------


BEFORE = described(
    part("shop"), part("orders", 1), part("old", 2),
    links=(link("shop", "orders"), link("orders", "old", route="down")),
    api=["orders", "old"],
)  # fmt: skip
AFTER = described(
    part("shop"), part("orders", 1, detail="checks codes"), part("codes", 2),
    links=(link("shop", "orders"), link("orders", "codes")),
    api=["orders", "codes"],
)  # fmt: skip


def test_what_differs_is_marked_on_the_project_as_it_is() -> None:
    found = diagram_delta.marked(BEFORE, AFTER)

    assert changes(found) == {
        "shop": "unchanged", "orders": "modified", "codes": "added", "old": "removed",
    }  # fmt: skip
    assert changes(found, "connections") == {
        "shop-orders": "unchanged", "orders-codes": "added", "orders-old": "removed",
    }  # fmt: skip
    # What is gone stands beside what took its place, in its frame, and its link has no old route.
    assert found["components"][-1]["col"] == 3
    assert "route" not in found["connections"][-1]
    [frame] = found["boundaries"]
    assert frame["wraps"] == ["orders", "codes", "old"] and "change" not in frame


def test_a_part_that_only_moved_is_unchanged() -> None:
    found = diagram_delta.marked(described(part("shop")), described(part("shop", 4)))
    assert changes(found) == {"shop": "unchanged"}


def test_a_frame_that_is_gone_comes_back_with_its_parts() -> None:
    before = described(part("shop"), part("old", 1), api=["old"])
    found = diagram_delta.marked(before, described(part("shop"), part("new", 1), web=["new"]))
    assert {f["label"]: (f.get("change"), f["wraps"]) for f in found["boundaries"]} == {
        "web": ("added", ["new"]),
        "api": ("removed", ["old"]),
    }


def test_all_is_new_where_nothing_was() -> None:
    found = diagram_delta.marked(described(), described(part("shop"), part("codes", 1)))
    assert set(changes(found).values()) == {"added"}


def test_a_plan_says_how_it_was_and_a_drawn_delta_how_it_is() -> None:
    plan = described(
        part("shop", change="modified"), part("codes", 1, change="added"),
        part("old", 2, change="removed"),
        links=(link("shop", "codes", change="added"), link("shop", "old")),
        api=["codes"], web=["old"],
    )  # fmt: skip

    was, now = diagram_delta.as_it_was(plan), diagram_delta.as_it_is(plan)

    assert changes(was) == {"shop": None, "old": None}
    assert changes(was, "connections") == {"shop-old": None}
    assert [frame["label"] for frame in was["boundaries"]] == ["web"]
    assert changes(now) == {"shop": None, "codes": None}
    assert diagram_delta.as_it_is(diagram_delta.marked(BEFORE, AFTER)) == AFTER


def test_only_architectures_are_compared() -> None:
    tree = {"diagram_type": "tree", "meta": {"title": "x"}}
    with pytest.raises(diagrams.DiagramsError, match="must be an architecture"):
        diagrams.compare({**BEFORE, "diagram_type": "tree"}, AFTER)
    with pytest.raises(diagrams.DiagramsError, match="must be an architecture"):
        diagrams.compare(BEFORE, tree)


def test_the_files_of_a_part_decide_where_the_descriptions_agree() -> None:
    marked = described(
        part("routes", files=["api/routes.py"], change="unchanged"),
        part("auth", 1, files=["./api/auth/"], change="added"),
        part("docs", 2, files="api/routes", change="unchanged"),
        part("bare", 3, change="unchanged"),
    )
    files = {"api/routes.py": 4, "api/auth/a.py": 2, "api/auth/b.py": 3, "README.md": 1}

    found, lines, unnamed = diagram_delta.checked(marked, files)

    assert changes(found) == {
        "routes": "modified", "auth": "added", "docs": "unchanged", "bare": "unchanged",
    }  # fmt: skip
    assert lines == {"routes": 4, "auth": 5}
    assert unnamed == ["README.md"]


# -- drawing --------------------------------------------------------------------------------


@pytest.fixture
def lead(orch: Orchestrator, project: str) -> str:
    return start(orch, project, flow("ship", agent("build"), team=SHARED))


def task_file(orch: Orchestrator, lead: str, name: str) -> Path:
    return Path(orch.agent(lead).cwd) / ".agents/tasks" / lead / name


def test_a_description_is_written_for_a_lead_that_may_write_nothing(
    orch: Orchestrator, lead: str
) -> None:
    orch.store.set_plan_state(lead, plans.PLANNING)
    file = f"./.agents/tasks/{lead}/plan.json"

    orch.draw_diagram(lead, file, described(part("shop", change="added")))

    assert changes(json.loads(task_file(orch, lead, "plan.json").read_text())) == {"shop": "added"}
    assert [each["name"] for each in orch.chat_diagrams(lead)] == ["plan"]


def test_nothing_is_written_outside_the_task_folder(orch: Orchestrator, lead: str) -> None:
    outside = Path(orch.agent(lead).cwd) / "package.json"
    outside.write_text("{}")
    for file in ("package.json", ".agents/tasks/other/plan.json", "../plan.json"):
        with pytest.raises(OrchestratorError, match="name a"):
            orch.draw_diagram(lead, file, described(part("shop")))
    with pytest.raises(OrchestratorError, match="name a file in"):
        orch.draw_diagram(lead, "package.json", before=described(part("shop")))
    assert outside.read_text() == "{}"


def test_what_a_chat_changed_is_compared_and_checked_against_git(
    orch: Orchestrator, project: str, lead: str, tree: Path
) -> None:
    committed(tree, "app/routes.py", "one\ntwo\n")
    (tree / "app/csv.py").write_text("a\nb\nc\n")  # not committed, nor known to Git
    (tree / "notes.md").write_text("x\n")
    before = described(part("routes", files=["app/routes.py"]))
    after = described(part("routes", files=["app/routes.py"]), part("csv", 1, files=["app/csv.py"]))
    file = f".agents/tasks/{lead}/delta.json"

    said = orch.draw_diagram(lead, file, after, before)

    assert "no part: notes.md." in said["note"]
    kept = json.loads(task_file(orch, lead, "delta.json").read_text())
    assert changes(kept) == {"routes": "modified", "csv": "added"}
    assert json.loads(task_file(orch, lead, "delta.before.json").read_text()) == before
    [found] = orch.chat_diagrams(lead)
    assert {each["id"]: each["lines"] for each in found["parts"]} == {"routes": 2, "csv": 3}
    start = git(tree, "rev-parse", "--short=7", "main")
    assert found["bases"] == [{"name": None, "branch": "main", "commit": start}]
    assert orch.chat_outcome(project, lead)["diagram"] == {"added": 1, "modified": 1, "removed": 0}

    # Drawn again from its own file, against the file of what was there.
    (tree / "notes.md").unlink()
    again = orch.draw_diagram(lead, file, before=f".agents/tasks/{lead}/delta.before.json")
    assert "note" not in again
    assert json.loads(task_file(orch, lead, "delta.json").read_text()) == kept


def test_in_several_repositories_a_file_is_below_its_repositorys_name(
    orch: Orchestrator, folder: Path
) -> None:
    lead = start(orch, "my-app", flow("ship", agent("build")))
    _, root = workspace(orch, lead)
    commit(root / "backend", "api.txt", "one\ntwo\n")
    after = described(part("api", files=["backend/api.txt"]), part("web", 1, files=["frontend"]))

    said = orch.draw_diagram(lead, f".agents/tasks/{lead}/delta.json", after, after)

    assert "note" not in said
    [found] = orch.chat_diagrams(lead)
    assert {each["id"]: each["change"] for each in found["parts"]} == {
        "api": "modified",
        "web": "unchanged",
    }
    assert [(base["name"], base["branch"]) for base in found["bases"]] == [("backend", "trunk")]


def test_it_is_drawn_unchecked_when_git_cannot_say(
    orch: Orchestrator, lead: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    def fails(*_: Any) -> None:
        raise OSError("no disk")

    monkeypatch.setattr(diagram_delta, "changed", fails)
    said = orch.draw_diagram(lead, f".agents/tasks/{lead}/delta.json", AFTER, BEFORE)
    assert (
        said["note"] == diagram_delta.CANT_CHECK.format("no disk") and Path(said["page"]).exists()
    )


def test_a_chat_without_a_drawing_says_so(orch: Orchestrator, project: str, lead: str) -> None:
    assert orch.chat_outcome(project, lead)["diagram"] is None
    assert diagram_views.planned_groups(lead) == []


def test_the_chats_row_says_which_repositories_its_plan_changes(
    orch: Orchestrator, project: str, lead: str
) -> None:
    plan = described(
        part("api", change="modified"), part("web", 1, change="unchanged"), part("x", 2),
        backend=["api"], frontend=["web"],
    )  # fmt: skip
    orch.draw_diagram(lead, f".agents/tasks/{lead}/plan.json", plan)

    def planned() -> list[str]:
        return next(chat["planned"] for chat in orch.chat_list(project) if chat["id"] == lead)

    assert planned() == []
    orch.store.set_plan_state(lead, plans.REVIEW)
    assert planned() == ["backend"]


# -- when the brief asks for them -----------------------------------------------------------


def asks(orch: Orchestrator, lead: str) -> tuple[bool, bool]:
    text = brief(orch, lead)
    return OF_PLAN in text, OF_DELTA in text


def test_a_plan_step_draws_the_plan_and_the_last_step_what_changed(
    orch: Orchestrator, project: str
) -> None:
    data = flow("planned", agent("plan"), GATE, agent("build"), agent("check"))
    data |= {"end": {"action": "pull_request"}, "team": SHARED}
    lead = start(orch, project, data)
    assert asks(orch, lead) == (True, False)
    end_turn(orch)
    assert asks(orch, lead) == (False, False)  # at the gate
    answer(orch, lead, "Approve")
    assert asks(orch, lead) == (False, False)  # build
    end_turn(orch)
    assert asks(orch, lead) == (False, True)


@pytest.mark.parametrize(
    ("blocks", "end", "expected"),
    [
        ([agent("build")], "pull_request", True),
        ([agent("look")], "none", False),
        ([agent("look")], "report", False),
        ([agent("build"), BLOCK], "pull_request", False),
    ],
)
def test_what_changed_is_asked_for_in_the_last_work_that_is_handed_over(
    orch: Orchestrator, project: str, blocks: list[dict[str, Any]], end: str, expected: bool
) -> None:
    orch.set_automation_profile(project, dials={"plan_first": "no"})
    lead = start(orch, project, {**flow("one", *blocks, team=SHARED), "end": {"action": end}})
    assert asks(orch, lead) == (False, expected)


def test_plan_first_brings_the_plans_diagram(orch: Orchestrator, project: str) -> None:
    data = {**flow("one", agent("build"), team=SHARED), "end": {"action": "pull_request"}}
    orch.set_automation_profile(project, dials={"plan_first": "large"})
    assert asks(orch, start(orch, project, data)) == (True, True)  # it judges
    orch.set_automation_profile(project, dials={"plan_first": "always"})
    assert asks(orch, start(orch, project, data)) == (True, False)  # nothing is done yet


def test_an_approved_plan_is_not_drawn_again(orch: Orchestrator, project: str) -> None:
    orch.set_automation_profile(project, dials={"plan_first": "large"})
    data = {**flow("one", agent("build"), team=SHARED), "end": {"action": "pull_request"}}
    lead = start(orch, project, data)
    plan = task_file(orch, lead, f"plans/{lead}-plan-1.md")
    plan.parent.mkdir(parents=True)
    plan.write_text("# The plan\n")
    assert asks(orch, lead) == (False, True)


def test_the_profile_decides_whether_the_plan_is_drawn(orch: Orchestrator, project: str) -> None:
    lead = start(orch, project, flow("planned", agent("plan"), GATE, agent("build")))

    def line() -> str:
        return next(each for each in brief(orch, lead).splitlines() if each.startswith(OF_PLAN))

    assert plan_first.LARGE_TASK in line()
    orch.set_automation_profile(plan_diagrams="always")
    assert "draw_diagram" in line() and plan_first.LARGE_TASK not in line()
    orch.set_automation_profile(project, plan_diagrams="never")
    assert "none, unless the user asks" in line()


def test_nothing_is_asked_while_it_is_off(
    orch: Orchestrator, lead: str, on: SimpleNamespace
) -> None:
    on.on = []
    assert "Diagram of" not in brief(orch, lead)


# -- the setting ----------------------------------------------------------------------------


def test_the_setting_makes_no_profile_custom_and_outlives_a_preset(
    orch: Orchestrator, project: str
) -> None:
    assert orch.automation_profile()["plan_diagrams"] == {"value": "large", "source": "defaults"}
    orch.set_automation_profile(plan_diagrams="always")
    view = orch.set_automation_profile(project, preset="autopilot")
    assert view["preset"] == "autopilot"
    assert view["plan_diagrams"] == {"value": "always", "source": "defaults"}
    view = orch.set_automation_profile(project, plan_diagrams="never")
    assert view["plan_diagrams"] == {"value": "never", "source": "project"}
    assert view["preset"] == "autopilot" and view["own"]["plan_diagrams"] == "never"
    view = orch.set_automation_profile(project, preset="review", plan_diagrams=None)
    assert view["plan_diagrams"]["value"] == "always"


def test_the_api_changes_it_and_refuses_another_value() -> None:
    client = TestClient(app, base_url="http://localhost", headers={"Origin": "http://localhost"})
    done = client.post("/api/automation", json={"plan_diagrams": "never"})
    assert done.json()["plan_diagrams"]["value"] == "never"
    refused = client.post("/api/automation", json={"plan_diagrams": "sometimes"})
    assert refused.status_code == 400 and "plan_diagrams must be one of" in refused.json()["error"]
    assert config.home().exists()
