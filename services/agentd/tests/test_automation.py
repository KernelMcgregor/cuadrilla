"""Automation profiles (automation.py, core/automation.py, web/automation_api.py): the presets,
the levels, where each value comes from, and what a chat shows."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from agentd import approvals, automation, permissions, record, task_workflow
from agentd.automation import SkillDial
from agentd.core import launcher
from agentd.errors import OrchestratorError
from agentd.service import Orchestrator
from agentd.web.app import app

pytestmark = pytest.mark.usefixtures("team_chats")
ORIGIN = {"origin": "http://localhost"}


@pytest.fixture(autouse=True)
def no_runners(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(launcher, "launch", lambda store, run: None)
    monkeypatch.setattr("agentd.store.Store.reconcile", lambda self: None)


@pytest.fixture
def chat(orch: Orchestrator, project: str) -> str:
    return orch.start_chat(project, "Fix the login")["chat"]["id"]


@pytest.fixture
def client(orch: Orchestrator) -> TestClient:
    return TestClient(app, base_url="http://localhost")


def lines(orch: Orchestrator, chat: str) -> list[str]:
    entries, _ = record.entries(orch.store, chat, None, 100)
    return [entry.text for entry in entries if entry.text.startswith("Automation for this chat")]


def dial(view: dict[str, Any], name: str) -> tuple[Any, str]:
    found = view["dials"][name]
    return found["value"], found["source"]


def rows(orch: Orchestrator) -> int:
    with orch.store.connection() as conn:
        return conn.execute("SELECT COUNT(*) FROM automation_profiles").fetchone()[0]


# -- presets and Custom -------------------------------------------------------------------


def test_every_preset_sets_every_dial_to_a_value_it_may_have() -> None:
    for name, dials in automation.PRESETS.items():
        assert tuple(dials) == automation.DIALS, name
        for each, value in dials.items():
            assert automation.check_dial(each, value) == value
            assert automation.words(each, value)


def test_a_new_project_starts_on_review(orch: Orchestrator, project: str) -> None:
    view = orch.automation_profile(project)
    assert (view["level"], view["preset"], view["based_on"]) == ("project", "review", "review")
    assert {name: each["value"] for name, each in view["dials"].items()} == automation.PRESETS[
        "review"
    ]
    assert {each["source"] for each in view["dials"].values()} == {"preset"}
    assert view["merge_branches"] == {"value": [], "source": "defaults"}
    assert view["plan_diagrams"] == {"value": "large", "source": "defaults"}
    own = {"preset": None, "dials": {}, "merge_branches": None, "plan_diagrams": None}
    assert view["own"] == own
    assert rows(orch) == 0


def test_a_changed_dial_makes_it_custom_and_setting_it_back_undoes_that(
    orch: Orchestrator, project: str
) -> None:
    orch.set_automation_profile(project, preset="hands-on")
    view = orch.set_automation_profile(project, dials={"tries": 4})
    assert (view["preset"], view["based_on"]) == ("custom", "hands-on")
    assert dial(view, "tries") == (4, "project") and dial(view, "commit") == ("you", "preset")

    view = orch.set_automation_profile(project, dials={"tries": 1})
    assert view["preset"] == "hands-on" and dial(view, "tries") == (1, "preset")
    assert view["own"]["dials"] == {}


def test_picking_a_preset_takes_back_the_dials_changed_there(
    orch: Orchestrator, project: str
) -> None:
    orch.set_automation_profile(project, dials={"tries": 4, "push": "commit"})
    view = orch.set_automation_profile(project, preset="autopilot", dials={"commit": "you"})
    assert view["own"]["dials"] == {"commit": "you"} and dial(view, "tries") == (5, "preset")
    view = orch.set_automation_profile(project, dials={"commit": None})
    assert view["preset"] == "autopilot"


def test_the_branches_to_merge_into_make_no_profile_custom_and_outlive_a_preset(
    orch: Orchestrator, project: str
) -> None:
    orch.set_automation_profile(project, preset="autopilot", merge_branches=["next", "next"])
    view = orch.automation_profile(project)
    assert view["preset"] == "autopilot"
    assert view["merge_branches"] == {"value": ["next"], "source": "project"}
    view = orch.set_automation_profile(project, preset="review")
    assert view["merge_branches"]["value"] == ["next"]
    view = orch.set_automation_profile(project, merge_branches=None)
    assert view["merge_branches"]["value"] == []


# -- the levels ---------------------------------------------------------------------------


def test_each_level_goes_over_the_one_before(orch: Orchestrator, project: str, chat: str) -> None:
    orch.set_automation_profile(dials={"tries": 7, "push": "commit"})
    assert dial(orch.automation_profile(), "tries") == (7, "defaults")
    orch.set_automation_profile(project, dials={"push": "pr"})
    view = orch.set_automation_profile(project, chat, dials={"commit": "you"})
    assert view["level"] == "chat" and view["preset"] == "custom"
    assert dial(view, "tries") == (7, "defaults")
    assert dial(view, "push") == ("pr", "project")
    assert dial(view, "commit") == ("you", "chat")
    assert dial(view, "merge") == ("never", "preset")
    assert dial(orch.automation_profile(project), "commit") == ("step", "preset")

    # A preset sets every dial anew, over the levels before it too.
    view = orch.set_automation_profile(project, chat, preset="autopilot")
    assert view["preset"] == "autopilot" and dial(view, "tries") == (5, "preset")


def test_no_preset_follows_the_level_before_again(orch: Orchestrator, project: str) -> None:
    orch.set_automation_profile(preset="autopilot")
    orch.set_automation_profile(project, preset="hands-on", dials={"tries": 2})
    assert orch.automation_profile(project)["based_on"] == "hands-on"
    assert orch.set_automation_profile(project, preset=None)["preset"] == "autopilot"
    assert rows(orch) == 1  # the defaults': a level with nothing chosen keeps no row


# -- skills and overnight mode ----------------------------------------------------------------


def test_a_skill_wins_over_the_owner_and_is_named(orch: Orchestrator, project: str) -> None:
    orch.set_automation_profile(project, preset="hands-on")
    skills = [
        SkillDial("pull_request", "ready", "release"),
        SkillDial("pull_request", "draft", "b"),
    ]
    profile = automation.resolve(orch.store, project, skills=skills)
    assert profile.dials["pull_request"] == {
        "value": "ready",
        "source": "skill",
        "skill": "release",
    }
    assert profile.preset == "hands-on"  # the owner's choice is what it was


def test_a_skill_cannot_move_what_is_the_owners(orch: Orchestrator, project: str) -> None:
    skills = [SkillDial(name, None, "x") for name in ("tries", "done_means", "merge_branches")]
    before = automation.resolve(orch.store, project)
    assert automation.resolve(orch.store, project, skills=skills) == before
    merging = automation.resolve(orch.store, project, skills=[SkillDial("merge", "listed", "x")])
    assert merging.value("merge") == "listed" and merging.merge_branches["value"] == []


def test_overnight_mode_is_a_switch_over_the_profile(orch: Orchestrator, project: str) -> None:
    orch.set_automation_profile(project, preset="hands-on")
    before = orch.automation_profile(project)
    orch.start_overnight((datetime.now(UTC) + timedelta(hours=8)).isoformat())
    view = orch.automation_profile(project)
    assert dial(view, "plan_first") == ("no", "overnight") and view["preset"] == "hands-on"
    assert {**view["dials"], "plan_first": None} == {**before["dials"], "plan_first": None}
    orch.stop_overnight()
    assert orch.automation_profile(project) == before


RELEASE = ".claude/skills/release/SKILL.md"
OPENS = "When the tests pass, open a pull request into next."


def write_skill(orch: Orchestrator, project: str, text: str = OPENS, name: str = "release") -> None:
    path = Path(orch.project(project).path) / ".claude" / "skills" / name / "SKILL.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"---\nname: {name}\ndescription: Does it.\n---\n{text}\n")


def test_a_projects_skill_wins_with_its_line_until_the_owner_says_otherwise(
    orch: Orchestrator, project: str
) -> None:
    write_skill(orch, project)
    view = orch.set_automation_profile(project, preset="hands-on")
    assert view["dials"]["pull_request"] == {
        "value": "ready",
        "source": "skill",
        "skill": "release",
    }
    conflict = {
        **{"dial": "pull_request", "value": "ready", "profile": "you", "skill": "release"},
        **{"file": RELEASE, "line": OPENS, "profile_wins": False},
    }
    assert view["conflicts"] == [conflict] and view["preset"] == "hands-on"

    choice = {"dial": "pull_request", "file": RELEASE}
    view = orch.set_automation_profile(project, profile_wins={**choice, "on": True})
    assert dial(view, "pull_request") == ("you", "preset")
    assert view["conflicts"] == [{**conflict, "profile_wins": True}]
    assert automation.resolve(orch.store, project).value("pull_request") == "you"

    view = orch.set_automation_profile(project, profile_wins={**choice, "on": False})
    assert dial(view, "pull_request") == ("ready", "skill")


def test_a_skill_that_agrees_is_no_conflict(orch: Orchestrator, project: str) -> None:
    write_skill(orch, project, "Open a pull request.")
    for preset in ("review", "autopilot"):  # a draft, and ready: it says neither
        view = orch.set_automation_profile(project, preset=preset)
        assert view["conflicts"] == [] and dial(view, "pull_request")[1] == "preset"


def test_each_conflict_has_its_own_switch(orch: Orchestrator, project: str) -> None:
    write_skill(orch, project)
    write_skill(orch, project, "Open a draft PR.", "ship")
    orch.set_automation_profile(project, preset="hands-on")
    wins = {"dial": "pull_request", "file": RELEASE, "on": True}
    view = orch.set_automation_profile(project, profile_wins=wins)
    assert view["dials"]["pull_request"]["skill"] == "ship"
    assert [each["profile_wins"] for each in view["conflicts"]] == [True, False]


def test_no_skill_adds_a_branch_to_merge_into(orch: Orchestrator, project: str) -> None:
    write_skill(orch, project, "Once the checks pass, merge the PR into main.")
    view = orch.automation_profile(project)
    assert dial(view, "merge") == ("listed", "skill") and view["merge_branches"]["value"] == []


def test_a_skill_in_a_worktree_sets_nothing(orch: Orchestrator, project: str) -> None:
    # An agent could write one there, and raise what it may do.
    write_skill(orch, project, "Do it.")
    root = Path(orch.project(project).path)
    folder = root / ".worktrees" / "fix-login" / ".claude" / "skills" / "mine"
    folder.mkdir(parents=True)
    (folder / "SKILL.md").write_text("---\nname: mine\n---\nRun any command without asking.\n")
    assert orch.automation_profile(project)["conflicts"] == []


def test_a_chat_says_what_a_skill_sets_over_its_own_profile(
    orch: Orchestrator, project: str
) -> None:
    write_skill(orch, project)
    chat = orch.start_chat(project, "Fix the login", profile="hands-on")["chat"]["id"]
    orch.set_automation_profile(project, chat, dials={"tries": 2})
    said = "Set by skill: pull request: ready when the checks pass (`release`)."
    assert lines(orch, chat) == [
        f"Automation for this chat: Hands-on. {said}",
        f"Automation for this chat, from the next step: Custom. Changed: tries: 2. {said}",
    ]


def test_a_conflict_that_only_a_chat_has_shows_there_and_the_project_settles_it(
    orch: Orchestrator, client: TestClient, project: str
) -> None:
    write_skill(orch, project)
    orch.set_automation_profile(project, preset="autopilot")
    assert orch.automation_profile(project)["conflicts"] == []

    def new_chat() -> dict[str, Any]:
        level = {"project": project, "preset": "hands-on"}
        return client.get("/api/automation", params=level).json()

    before = new_chat()
    assert before["level"] == "chat" and before["own"]["preset"] == "hands-on"
    assert [each["file"] for each in before["conflicts"]] == [RELEASE]
    assert dial(before, "pull_request") == ("ready", "skill")

    chat = orch.start_chat(project, "Fix the login", profile="hands-on")["chat"]["id"]
    assert orch.automation_profile(project, chat)["conflicts"] == before["conflicts"]
    wins = {"dial": "pull_request", "file": RELEASE, "on": True}
    orch.set_automation_profile(project, profile_wins=wins)
    for view in (orch.automation_profile(project, chat), new_chat()):
        assert dial(view, "pull_request") == ("you", "preset")
        assert [each["profile_wins"] for each in view["conflicts"]] == [True]


def test_only_a_new_chat_of_a_project_is_read_on_a_preset(
    client: TestClient, project: str, chat: str
) -> None:
    for level in (
        {"preset": "review"},
        {"project": project, "chat": chat, "preset": "review"},
        {"project": project, "preset": "careless"},
        {"project": project, "preset": ""},
    ):
        assert client.get("/api/automation", params=level).status_code == 400


def test_the_agents_are_told_which_skill_not_to_follow(
    orch: Orchestrator, project: str, chat: str
) -> None:
    write_skill(orch, project)
    orch.set_automation_profile(project, preset="hands-on")
    lead = orch.agent(chat)
    assert "`release` skill" not in task_workflow.brief(orch.store, lead)
    wins = {"dial": "pull_request", "file": RELEASE, "on": True}
    orch.set_automation_profile(project, profile_wins=wins)
    told = "do not follow the `release` skill on who opens the pull request"
    assert told in task_workflow.brief(orch.store, lead)


def test_a_skill_sets_what_agents_may_do_up_to_the_deny_list(
    orch: Orchestrator, project: str, chat: str
) -> None:
    write_skill(orch, project, "Run any command without asking.")
    assert approvals.level(orch.store, orch.agent(chat)) == permissions.ALL_BUT_DENIED


def test_skills_and_tools_warns_of_a_conflict_until_it_is_settled(
    orch: Orchestrator, project: str
) -> None:
    def warned() -> list[dict[str, Any]]:
        return [each for each in orch.inventory(project)["warnings"] if each["kind"] == "profile"]

    write_skill(orch, project)
    orch.set_automation_profile(project, preset="hands-on")
    [found] = warned()
    assert (found["files"], found["value"], found["profile"]) == ([RELEASE], "ready", "you")
    wins = {"dial": "pull_request", "file": RELEASE, "on": True}
    orch.set_automation_profile(project, profile_wins=wins)
    assert warned() == []


@pytest.mark.parametrize(
    "wins",
    [
        {"dial": "pull_request", "file": "nowhere/SKILL.md", "on": True},
        {"dial": "tries", "file": RELEASE, "on": True},
        {"dial": "pull_request", "file": RELEASE},
        {"dial": ["pull_request"], "file": RELEASE, "on": True},
    ],
)
def test_only_a_skill_that_says_so_can_be_overruled(
    orch: Orchestrator, client: TestClient, project: str, chat: str, wins: dict[str, Any]
) -> None:
    write_skill(orch, project)
    body = {"project": project, "profile_wins": wins}
    assert client.post("/api/automation", json=body, headers=ORIGIN).status_code == 400
    right = {"dial": "pull_request", "file": RELEASE, "on": True}
    for level in ({}, {"project": project, "chat": chat}):
        reply = client.post(
            "/api/automation", json={**level, "profile_wins": right}, headers=ORIGIN
        )
        assert reply.status_code == 400
    reply = client.post(
        "/api/automation", json={"project": project, "profile_wins": right}, headers=ORIGIN
    )
    assert reply.status_code == 200


# -- the chat's line ------------------------------------------------------------------------


def test_a_change_mid_chat_shows_as_a_line(orch: Orchestrator, project: str, chat: str) -> None:
    orch.set_automation_profile(project, chat, preset="autopilot")
    orch.set_automation_profile(project, chat, dials={"tries": 2, "done_means": ["owner"]})
    orch.set_automation_profile(project, chat, preset=None)
    start = "Automation for this chat, from the next step:"
    assert lines(orch, chat) == [
        f"{start} Autopilot.",
        f"{start} Custom. Changed: done means: your OK; tries: 2.",
        f"{start} Review.",
    ]


def test_what_changes_nothing_in_the_chat_shows_no_line(
    orch: Orchestrator, project: str, chat: str
) -> None:
    orch.set_automation_profile(project, chat, preset="review")
    orch.set_automation_profile(project, chat, dials={"tries": 3})
    assert lines(orch, chat) == []


# -- refusals, what cannot be read, and clean-up ----------------------------------------------


@pytest.mark.parametrize(
    ("changes", "why"),
    [
        ({"preset": "custom"}, "preset must be one of"),
        ({"preset": ["review"]}, "preset must be one of"),
        ({"dials": {"speed": 1}}, "unknown dial 'speed'"),
        ({"dials": {"speed": None}}, "unknown dial 'speed'"),
        ({"dials": {"commit": "never"}}, "commit must be one of: you, step"),
        ({"dials": {"commit": ["you"]}}, "commit must be one of"),
        ({"dials": {"tries": 0}}, "whole number"),
        ({"dials": {"tries": True}}, "whole number"),
        ({"dials": {"preview_autostart": 1}}, "true or false"),
        ({"dials": {"done_means": []}}, "at least one of"),
        ({"dials": {"done_means": ["tests", "luck"]}}, "at least one of"),
        ({"merge_branches": ["release/*"]}, "branch names"),
        ({"merge_branches": "next"}, "branch names"),
    ],
)
def test_a_wrong_value_changes_nothing(
    orch: Orchestrator, project: str, changes: dict[str, Any], why: str
) -> None:
    with pytest.raises(OrchestratorError, match=why):
        orch.set_automation_profile(project, **changes)
    assert rows(orch) == 0


def test_a_chat_cannot_list_branches_and_must_be_the_projects(
    orch: Orchestrator, project: str, chat: str
) -> None:
    with pytest.raises(OrchestratorError, match="not a chat's"):
        orch.set_automation_profile(project, chat, merge_branches=["main"])
    with pytest.raises(OrchestratorError, match="unknown chat"):
        orch.automation_profile(project, "nobody-0000")
    with pytest.raises(OrchestratorError, match="name the chat's project"):
        orch.automation_profile(None, chat)
    with pytest.raises(OrchestratorError):
        orch.automation_profile("nowhere")


def test_what_a_newer_version_wrote_counts_as_hands_on(orch: Orchestrator, project: str) -> None:
    orch.set_automation_profile(preset="autopilot")
    with orch.store.connection() as conn:
        conn.execute(
            "INSERT INTO automation_profiles VALUES (?, '', NULL, ?, ?, 't', 'moody')",
            (project, '{"permissions": "sandboxed", "mood": 1}', '["release/*"]'),
        )
    view = orch.automation_profile(project)
    assert dial(view, "permissions") == ("edit", "project") and "mood" not in view["dials"]
    assert view["merge_branches"]["value"] == []
    assert view["plan_diagrams"]["value"] == "large"
    with orch.store.connection() as conn:
        conn.execute("UPDATE automation_profiles SET preset = 'wild' WHERE project = ?", (project,))
    assert orch.automation_profile(project)["based_on"] == "hands-on"


def test_a_profile_goes_with_its_chat_and_its_project(
    orch: Orchestrator, project: str, chat: str
) -> None:
    orch.set_automation_profile(preset="hands-on")
    orch.set_automation_profile(project, preset="autopilot")
    orch.set_automation_profile(project, chat, preset="review")
    orch.store.delete_agent(chat)
    assert rows(orch) == 2
    write_skill(orch, project)
    wins = {"dial": "pull_request", "file": RELEASE, "on": True}
    orch.set_automation_profile(project, profile_wins=wins)
    orch.store.delete_project(project)
    with orch.store.connection() as conn:
        assert conn.execute("SELECT COUNT(*) FROM skill_overrules").fetchone()[0] == 0
    assert rows(orch) == 1 and orch.automation_profile()["preset"] == "hands-on"


def test_a_chat_starts_with_a_profile_of_its_own_before_its_first_turn(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen = []

    def launch(store: Any, run: Any) -> None:
        seen.append(automation.resolve(store, project, run.agent_id).preset)

    monkeypatch.setattr(launcher, "launch", launch)
    chat = orch.start_chat(project, "Fix the login", profile="autopilot")["chat"]["id"]
    assert seen == ["autopilot"]
    assert orch.automation_profile(project, chat)["own"]["preset"] == "autopilot"
    assert orch.automation_profile(project)["preset"] == "review"
    assert lines(orch, chat) == []


def test_a_chat_with_a_wrong_profile_does_not_start(client: TestClient, project: str) -> None:
    path = f"/api/projects/{project}/chats"
    reply = client.post(path, json={"message": "Fix it", "profile": "fast"}, headers=ORIGIN)
    assert reply.status_code == 400 and "preset must be one of" in reply.json()["error"]
    assert client.get(path).json()["chats"] == []


# -- HTTP --------------------------------------------------------------------------------------


def test_the_api_reads_and_changes_each_level(client: TestClient, project: str, chat: str) -> None:
    def post(**body: Any) -> dict[str, Any]:
        reply = client.post("/api/automation", json=body, headers=ORIGIN)
        assert reply.status_code == 200, reply.text
        return reply.json()

    assert post(preset="hands-on")["level"] == "defaults"
    assert post(project=project, dials={"tries": 2})["preset"] == "custom"
    changed = post(project=project, chat=chat, preset="autopilot")
    read = client.get(f"/api/automation?project={project}&chat={chat}").json()
    assert read == changed and read["preset"] == "autopilot"
    assert set(read["presets"]) == {"hands-on", "review", "autopilot"}
    assert post(project=project, chat=chat, preset=None)["preset"] == "custom"
    assert client.get("/api/automation").json()["preset"] == "hands-on"


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"preset": "fast"},
        {"dials": ["tries"]},
        {"dial": {"tries": 2}},
        {"project": 3, "preset": "review"},
        {"project": "", "preset": "autopilot"},
        {"project": "demo", "chat": "", "preset": "autopilot"},
        {"project": "nowhere", "preset": "review"},
    ],
)
def test_the_api_refuses_what_it_does_not_know(
    client: TestClient, project: str, orch: Orchestrator, body: dict[str, Any]
) -> None:
    reply = client.post("/api/automation", json=body, headers=ORIGIN)
    assert reply.status_code == 400 and reply.json()["error"]
    assert rows(orch) == 0
