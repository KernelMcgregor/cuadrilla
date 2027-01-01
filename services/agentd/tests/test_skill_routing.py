from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
from fakeprovider import FakeClaude, FakeCodex, claude_runs, codex_runs
from test_skills import basic, write_skill

from agentd import config, mcp_server, plan_guard, providers, skill_routing, skills
from agentd.errors import OrchestratorError
from agentd.loadout import Loadout
from agentd.models import RunStatus
from agentd.providers.claude import ClaudeProvider, loadout_flags
from agentd.service import Orchestrator

RENDERER = "apps/desktop/src/renderer/"


@pytest.fixture
def app(tmp_path: Path) -> Path:
    path = tmp_path / "my-app"
    path.mkdir()
    return path


@pytest.fixture
def user_dir(tmp_path: Path) -> Path:
    path = tmp_path / "claude-user" / "skills"
    path.mkdir(parents=True)
    return path


def repo(project: Path, name: str, extra: str = "", body: str = "Do the thing.\n") -> None:
    write_skill(project / ".claude" / "skills", name, basic(name, extra), body)


def vendored(
    project: Path, name: str, reviewed: bool, overlay: str = "", body: str = "Do the thing.\n"
) -> None:
    set_dir = project / ".agents" / "skills" / "vendor" / "upstream-set"
    write_skill(set_dir, name, basic(name), body)
    listed = f'"{name}"' if reviewed else ""
    table = f"\n[claude.{name}]\n{overlay}" if overlay else ""
    (set_dir / "vendor.toml").write_text(f"reviewed = [{listed}]\n{table}", encoding="utf-8")


OVERLAY = 'argument-hint = "<path/to/*.plan.md>"\n'


def the_app(app: Path) -> None:
    """A repo with a renderer skill, a provider skill and a few without paths."""
    repo(app, "renderer-change", 'paths: "apps/desktop/src/renderer/**"\ntags: [ui]')
    repo(app, "add-source-plugin", 'paths: "services/agentd/src/agentd/providers/**"')
    repo(app, "check", "tags: [checks]")
    repo(app, "schema-change", 'paths: "services/agentd/src/agentd/store.py"')
    repo(app, "work-an-issue")


def scan(app: Path, user_dir: Path) -> skills.Registry:
    return skills.scan(app, user_dir=user_dir)


# Choosing


def test_a_renderer_slice_gets_the_renderer_skill_and_not_the_provider_one(
    app: Path, user_dir: Path
) -> None:
    the_app(app)

    routing = skill_routing.choose(scan(app, user_dir), owned_paths=[RENDERER])

    assert routing.chosen == ["renderer-change"]
    assert "add-source-plugin" in routing.hidden
    assert "renderer-change" not in routing.hidden


def test_paths_then_tags_then_the_leads_names(app: Path, user_dir: Path) -> None:
    the_app(app)

    routing = skill_routing.choose(
        scan(app, user_dir),
        owned_paths=["services/agentd/src/agentd/store.py"],
        tags=["checks"],
        names=["work-an-issue", "check"],
    )

    assert routing.chosen == ["schema-change", "check", "work-an-issue"]
    assert routing.hidden == ["add-source-plugin", "renderer-change"]


@pytest.mark.parametrize(
    ("glob", "owned", "routed"),
    [
        ("apps/desktop/src/renderer/**", "apps/desktop/", True),  # the slice holds the glob
        ("apps/desktop/src/renderer/**", "apps/desktop/src/renderer/panes/", True),
        ("apps/desktop/src/**/*.tsx", "apps/desktop/src/renderer/", True),
        ("apps/desktop/src/*.tsx", "apps/desktop/src/renderer/", False),  # one level only
        ("apps/web/**", "apps/desktop/", False),
        ("**/*.py", "services/agentd/", True),
        ("services/agentd/src/agentd/store.py", "services/agentd/src/agentd/store.py", True),
        ("services/**/*.py", "services/agentd/src/agentd/store.py", True),
        ("services/**/*.py", "docs/spec.md", False),
    ],
)
def test_a_skills_paths_route_it_when_they_reach_into_an_owned_path(
    app: Path, user_dir: Path, glob: str, owned: str, routed: bool
) -> None:
    repo(app, "scoped", f'paths: "{glob}"')

    routing = skill_routing.choose(scan(app, user_dir), owned_paths=[owned])

    assert (routing.chosen == ["scoped"]) is routed


def test_at_most_eight_skills_and_the_rest_are_reported(app: Path, user_dir: Path) -> None:
    for n in range(10):
        repo(app, f"ui-{n}", "tags: [ui]")

    routing = skill_routing.choose(scan(app, user_dir), tags=["ui"])

    assert routing.chosen == [f"ui-{n}" for n in range(8)]
    assert routing.dropped == ["ui-8", "ui-9"]
    assert routing.hidden == ["ui-8", "ui-9"]


def test_a_user_skill_wins_over_the_repos_copy(app: Path, user_dir: Path) -> None:
    repo(app, "check", "tags: [checks]", body="The repo's check.\n")
    write_skill(user_dir, "check", basic("check", "tags: [checks]"), "My own check.\n")
    registry = scan(app, user_dir)

    routing = skill_routing.choose(registry, tags=["checks"])
    text = skill_routing.preload(app, registry, routing.chosen, user_dir=user_dir).text

    assert routing.chosen == ["check"]
    assert "My own check." in text and "The repo's check." not in text


def test_unreviewed_vendored_skills_are_never_routed(app: Path, user_dir: Path) -> None:
    vendored(app, "risky", reviewed=False)
    registry = scan(app, user_dir)

    with pytest.raises(ValueError, match="risky.*unreviewed"):
        skill_routing.choose(registry, names=["risky"])
    assert skill_routing.choose(registry, owned_paths=[RENDERER]).hidden == ["risky"]


def test_a_reviewed_vendored_skill_can_be_chosen(app: Path, user_dir: Path) -> None:
    vendored(app, "debugging", reviewed=True)

    routing = skill_routing.choose(scan(app, user_dir), names=["debugging"])

    assert routing.chosen == ["debugging"]


def test_an_unknown_skill_name_is_refused(app: Path, user_dir: Path) -> None:
    the_app(app)

    with pytest.raises(ValueError, match="no skill 'nope'"):
        skill_routing.choose(scan(app, user_dir), names=["nope"])


# Preloading


def test_the_preload_holds_each_chosen_skills_body(app: Path, user_dir: Path) -> None:
    repo(app, "renderer-change", 'paths: "apps/**"', body="Use the renderer's store.\n")
    repo(app, "check", body="Run the checks.\n")
    registry = scan(app, user_dir)

    loaded = skill_routing.preload(app, registry, ["renderer-change"], user_dir)

    assert loaded.text.startswith("## Skills\n")
    assert "### renderer-change\n\nUse the renderer's store." in loaded.text
    assert "Run the checks." not in loaded.text
    assert loaded.names == ["renderer-change"]
    assert loaded.tokens == skill_routing.tokens(registry, ["renderer-change"])


def test_a_claude_agent_gets_a_vendored_skills_overlay_merged_into_its_frontmatter(
    app: Path, user_dir: Path
) -> None:
    vendored(app, "tdd", reviewed=True, overlay=OVERLAY, body="Write the test first.\n")
    repo(app, "check", "model: opus", body="Run the checks.\n")
    registry = scan(app, user_dir)

    loaded = skill_routing.preload(app, registry, ["tdd", "check"], user_dir, claude=True)

    front = (
        "---\nname: tdd\ndescription: Does tdd. Use when tdd is needed.\n"
        "argument-hint: <path/to/*.plan.md>\n---"
    )
    assert f"### tdd\n\n{front}\n\nWrite the test first." in loaded.text
    assert "### check\n\nRun the checks." in loaded.text  # no overlay: the body alone
    assert loaded.names == ["tdd", "check"]


def test_another_provider_gets_the_vendored_skill_as_is(app: Path, user_dir: Path) -> None:
    vendored(app, "tdd", reviewed=True, overlay=OVERLAY, body="Write the test first.\n")
    registry = scan(app, user_dir)

    loaded = skill_routing.preload(app, registry, ["tdd"], user_dir)

    assert "### tdd\n\nWrite the test first." in loaded.text
    assert "argument-hint" not in loaded.text


def test_a_skill_gone_since_the_spawn_is_left_out_of_the_preload(app: Path, user_dir: Path) -> None:
    repo(app, "check")
    registry = scan(app, user_dir)

    loaded = skill_routing.preload(app, registry, ["check", "gone"], user_dir)

    assert loaded.names == ["check"] and "gone" not in loaded.text
    assert loaded.tokens == skill_routing.tokens(registry, ["check"])


def test_preloading_a_slices_skills_is_much_smaller_than_loading_every_skill(
    app: Path, user_dir: Path
) -> None:
    """The measured reduction (#30): 2 of 12 similar skills is a sixth of the text."""
    body = "A step of the procedure, with the reason for it.\n" * 40
    for n in range(10):
        repo(app, f"other-{n}", body=body)
    repo(app, "renderer-change", 'paths: "apps/desktop/src/renderer/**"', body=body)
    repo(app, "renderer-tests", 'paths: "apps/desktop/src/renderer/**"', body=body)
    registry = scan(app, user_dir)

    routing = skill_routing.choose(registry, owned_paths=[RENDERER])
    routed = skill_routing.preload(app, registry, routing.chosen, user_dir).tokens
    every = skill_routing.tokens(registry, [skill.name for skill in registry.skills])

    assert routing.chosen == ["renderer-change", "renderer-tests"]
    assert routed * 6 == every


# Hiding: the turn's settings (Claude)


def settings_of(flags: list[str]) -> dict:
    return json.loads(flags[flags.index("--settings") + 1])


def test_the_settings_turn_off_and_deny_every_hidden_skill() -> None:
    flags = loadout_flags(Loadout(), hidden_skills=["add-source-plugin", "check"])

    settings = settings_of(flags)
    assert settings["skillOverrides"] == {"add-source-plugin": "off", "check": "off"}
    assert settings["permissions"]["deny"] == [
        "Skill(skill:add-source-plugin)",
        "Skill(skill:check)",
    ]
    assert "hooks" not in settings  # no guard, no canary: nothing to wait for


def test_hidden_skills_join_the_ownership_guard_in_one_settings() -> None:
    flags = loadout_flags(Loadout(), Path("/c"), owned=("/w", ["a/"]), hidden_skills=["check"])

    assert flags.count("--settings") == 1
    settings = settings_of(flags)
    assert len(settings["hooks"]["PreToolUse"]) == 1
    assert settings["skillOverrides"] == {"check": "off"}


def test_without_routing_the_settings_hide_nothing() -> None:
    assert "--settings" not in loadout_flags(Loadout())
    assert "--settings" not in loadout_flags(Loadout(), hidden_skills=[])


# Logging the skills an agent invoked


def test_a_skill_the_agent_invokes_is_logged() -> None:
    line = {
        "type": "assistant",
        "message": {
            "content": [{"type": "tool_use", "name": "Skill", "input": {"skill": "check"}}]
        },
    }

    events = ClaudeProvider().parse(json.dumps(line))

    assert [(event.kind, event.text) for event in events][-1] == ("skill", "check")


# Spawning and the turn


@pytest.fixture(autouse=True)
def no_user_skills(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Never the real ~/.claude/skills."""
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / "claude-config"))


@pytest.fixture
def claude(orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch) -> str:
    """FakeClaude as `claude`, and the app's skills in the project. Returns the project."""
    monkeypatch.setenv(
        "ORCH_PROVIDERS", "fake=fakeprovider:FakeProvider,claude=fakeprovider:FakeClaude"
    )
    monkeypatch.setitem(providers.PROVIDERS, "claude", FakeClaude())
    the_app(Path(orch.project(project).path))
    return project


def test_a_worker_with_owned_paths_stores_its_routed_skills(
    orch: Orchestrator, claude: str
) -> None:
    worker = orch.create_agent(claude, provider="claude", worktree=False, owned_paths=[RENDERER])

    assert json.loads(orch.agent(worker.id).skills) == ["renderer-change"]


def test_an_agent_without_a_slice_has_no_routing(orch: Orchestrator, claude: str) -> None:
    plain = orch.create_agent(claude, provider="claude", worktree=False)

    assert orch.agent(plain.id).skills is None


def test_the_leads_choice_is_checked_and_past_the_limit_noted(
    orch: Orchestrator, claude: str
) -> None:
    with pytest.raises(OrchestratorError, match="no skill 'nope'"):
        orch.create_agent(claude, provider="claude", skills=["nope"])
    path = Path(orch.project(claude).path)
    for n in range(8):
        repo(path, f"ui-{n}", "tags: [ui]")

    worker = orch.create_agent(
        claude, provider="claude", worktree=False, skill_tags=["ui"], skills=["check"]
    )

    assert len(json.loads(orch.agent(worker.id).skills)) == 8
    assert worker.provider_note == "skills past the limit of 8, not routed: ui-7, check"


def test_the_mcp_tool_reads_comma_separated_names() -> None:
    assert mcp_server._names("") is None
    assert mcp_server._names("renderer-change, check,") == ["renderer-change", "check"]


def test_a_routed_turn_preloads_its_skills_and_hides_the_rest(
    orch: Orchestrator, claude: str
) -> None:
    worker = orch.create_agent(claude, provider="claude", worktree=False, owned_paths=[RENDERER])

    orch.send(worker.id, "hello")
    done, _ = orch.wait([worker.id], timeout=30)

    assert done
    run = orch.store.runs_of(worker.id)[-1]
    assert run.status is RunStatus.DONE, run.error
    (seen,) = claude_runs(config.run_dir(run.id))
    system = seen["argv"][seen["argv"].index("--append-system-prompt") + 1]
    assert "## Skills" in system and "### renderer-change" in system
    assert "### check" not in system
    hidden = settings_of(seen["argv"])["skillOverrides"]
    assert set(hidden) == {"add-source-plugin", "check", "schema-change", "work-an-issue"}
    infos = [event.text for event in orch.store.events(worker.id) if event.kind == "info"]
    assert any(re.match(r"skills routed: renderer-change \(\d+ of \d+ tokens", t) for t in infos)


def test_a_routed_skill_gone_from_the_working_directory_is_named(
    orch: Orchestrator, claude: str
) -> None:
    worker = orch.create_agent(claude, provider="claude", worktree=False, owned_paths=[RENDERER])
    skill = Path(worker.cwd) / ".claude" / "skills" / "renderer-change" / "SKILL.md"
    skill.unlink()
    skill.parent.rmdir()

    orch.send(worker.id, "hello")
    done, _ = orch.wait([worker.id], timeout=30)

    assert done
    infos = [event.text for event in orch.store.events(worker.id) if event.kind == "info"]
    (note,) = [text for text in infos if text.startswith("skills routed")]
    assert note.startswith("skills routed: none (0 of ")
    assert note.endswith(f"; not found in {worker.cwd}: renderer-change")


@pytest.fixture
def both(orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch) -> str:
    """FakeClaude as `claude` and FakeCodex as `codex`, and a reviewed vendored skill with a
    Claude overlay in the project. Returns the project."""
    monkeypatch.setenv(
        "ORCH_PROVIDERS",
        "fake=fakeprovider:FakeProvider,claude=fakeprovider:FakeClaude,"
        "codex=fakeprovider:FakeCodex",
    )
    monkeypatch.setitem(providers.PROVIDERS, "claude", FakeClaude())
    monkeypatch.setitem(providers.PROVIDERS, "codex", FakeCodex())
    path = Path(orch.project(project).path)
    vendored(path, "tdd", reviewed=True, overlay=OVERLAY, body="Write the test first.\n")
    return project


def routed_system_prompt(orch: Orchestrator, project: str, provider: str) -> str:
    worker = orch.create_agent(project, provider=provider, worktree=False, skills=["tdd"])
    orch.send(worker.id, "hello")
    done, _ = orch.wait([worker.id], timeout=30)
    assert done
    run = orch.store.runs_of(worker.id)[-1]
    assert run.status is RunStatus.DONE, run.error
    if provider == "claude":
        (seen,) = claude_runs(config.run_dir(run.id))
        return seen["argv"][seen["argv"].index("--append-system-prompt") + 1]
    (seen,) = codex_runs(config.run_dir(run.id))
    return seen["prompt"]


def test_a_routed_vendored_skill_carries_its_overlay_to_claude_only(
    orch: Orchestrator, both: str
) -> None:
    claude = routed_system_prompt(orch, both, "claude")
    codex = routed_system_prompt(orch, both, "codex")

    assert "### tdd\n\n---\n" in claude and "argument-hint: <path/to/*.plan.md>" in claude
    assert "### tdd\n\nWrite the test first." in codex
    assert "argument-hint" not in codex


# using-superpowers: every lead's turn, never a worker's


def turn_of(orch: Orchestrator, agent_id: str) -> tuple[str, list[str]]:
    """The system prompt and the argv of the agent's last turn, after running one."""
    orch.send(agent_id, "hello")
    done, _ = orch.wait([agent_id], timeout=30)
    assert done
    run = orch.store.runs_of(agent_id)[-1]
    assert run.status is RunStatus.DONE, run.error
    (seen,) = claude_runs(config.run_dir(run.id))
    argv = seen["argv"]
    return argv[argv.index("--append-system-prompt") + 1], argv


def with_superpowers(orch: Orchestrator, project: str, reviewed: bool = True) -> None:
    vendored(Path(orch.project(project).path), "using-superpowers", reviewed=reviewed)


def test_a_leads_turn_preloads_using_superpowers_and_hides_nothing(
    orch: Orchestrator, claude: str
) -> None:
    with_superpowers(orch, claude)
    lead = orch.create_agent(claude, role="lead", provider="claude")

    system, argv = turn_of(orch, lead.id)

    assert "### using-superpowers" in system
    assert "Other skills are not available" not in system
    assert "skillOverrides" not in (settings_of(argv) if "--settings" in argv else {})
    assert orch.agent(lead.id).skills is None
    infos = [event.text for event in orch.store.events(lead.id) if event.kind == "info"]
    assert any(
        re.match(r"skills preloaded for a lead: using-superpowers, lead-task \(\d+ tokens\)", t)
        for t in infos
    )


def test_a_workers_turn_does_not_preload_using_superpowers(orch: Orchestrator, claude: str) -> None:
    with_superpowers(orch, claude)
    plain = orch.create_agent(claude, provider="claude", worktree=False)
    routed = orch.create_agent(claude, provider="claude", worktree=False, owned_paths=[RENDERER])

    plain_system, _ = turn_of(orch, plain.id)
    routed_system, routed_argv = turn_of(orch, routed.id)

    assert "using-superpowers" not in plain_system
    assert "using-superpowers" not in routed_system
    assert "using-superpowers" in settings_of(routed_argv)["skillOverrides"]


def test_a_routed_lead_keeps_using_superpowers(orch: Orchestrator, claude: str) -> None:
    with_superpowers(orch, claude)
    lead = orch.create_agent(claude, role="lead", provider="claude", skills=["check"])

    system, argv = turn_of(orch, lead.id)

    assert "### check" in system and "### using-superpowers" in system
    assert "using-superpowers" not in settings_of(argv)["skillOverrides"]
    assert json.loads(orch.agent(lead.id).skills) == ["check"]


@pytest.mark.parametrize("vendor", ["none", "unreviewed"])
def test_a_lead_gets_no_using_superpowers_the_project_cannot_route(
    orch: Orchestrator, claude: str, vendor: str
) -> None:
    if vendor == "unreviewed":
        with_superpowers(orch, claude, reviewed=False)
    lead = orch.create_agent(claude, role="lead", provider="claude")

    system, _ = turn_of(orch, lead.id)

    assert "using-superpowers" not in system
    assert "### lead-task" in system  # built in: every project can route it


# lead-task: built into agentd, preloaded for every lead


def test_the_built_in_lead_task_skill_reads_without_problems() -> None:
    registry = skill_routing.with_built_in(skills.Registry())

    (skill,) = [s for s in registry.skills if s.name == "lead-task"]
    assert skill.source == {"kind": "built-in"} and skill.trust == "yours"
    assert skill.description and skill.tokens < 2500
    assert registry.problems == []


def test_the_lead_task_skill_covers_sizing_slices_models_the_plan_and_briefs() -> None:
    registry = skill_routing.with_built_in(skills.Registry())
    (skill,) = [s for s in registry.skills if s.name == "lead-task"]
    text = skills.body(skill_routing.location(skill, Path("."), Path(".")))

    for section in plan_guard.SECTIONS:
        assert f"## {section}" in text, section
    for term in ("owned_paths", "after", "hard-worker", "one worker", "contract", "spawn_agent"):
        assert term in text, term
    for heading in ("Goal:", "Context:", "Owned paths:", "Done when:", "Report:"):
        assert heading in text, heading


def test_a_project_or_user_copy_wins_over_the_built_in_one(app: Path, user_dir: Path) -> None:
    repo(app, "lead-task", body="Our own way to plan.\n")

    registry = skill_routing.with_built_in(scan(app, user_dir))
    loaded = skill_routing.preload(app, registry, ["lead-task"], user_dir=user_dir)

    assert skill_routing.routable(registry)["lead-task"].source["kind"] == "repo"
    assert "Our own way to plan." in loaded.text


def test_an_unreviewed_vendored_copy_leaves_the_built_in_one(app: Path, user_dir: Path) -> None:
    vendored(app, "lead-task", reviewed=False, body="Not reviewed.\n")

    registry = skill_routing.with_built_in(scan(app, user_dir))

    assert skill_routing.routable(registry)["lead-task"].source["kind"] == "built-in"


def test_a_leads_turn_preloads_lead_task_in_a_project_without_skills(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(
        "ORCH_PROVIDERS", "fake=fakeprovider:FakeProvider,claude=fakeprovider:FakeClaude"
    )
    monkeypatch.setitem(providers.PROVIDERS, "claude", FakeClaude())
    lead = orch.create_agent(project, role="lead", provider="claude")

    system, argv = turn_of(orch, lead.id)

    assert "### lead-task" in system and "## Size the task" in system
    assert "skillOverrides" not in (settings_of(argv) if "--settings" in argv else {})
    infos = [event.text for event in orch.store.events(lead.id) if event.kind == "info"]
    assert any(re.match(r"skills preloaded for a lead: lead-task \(\d+ tokens\)", t) for t in infos)


def test_a_worker_never_gets_lead_task(orch: Orchestrator, claude: str) -> None:
    plain = orch.create_agent(claude, provider="claude", worktree=False)
    routed = orch.create_agent(claude, provider="claude", worktree=False, owned_paths=[RENDERER])

    plain_system, _ = turn_of(orch, plain.id)
    routed_system, routed_argv = turn_of(orch, routed.id)

    assert "lead-task" not in plain_system and "lead-task" not in routed_system
    assert "lead-task" not in settings_of(routed_argv)["skillOverrides"]
