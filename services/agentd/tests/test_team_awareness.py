"""Team awareness: the system prompt lists the agent's team and the bus rules (core/bus.py
team_prompt), and the agent's identity file is given back at the start of every session
(runner.identity_section, providers/kit.py with_role_prefix)."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest
from fakeprovider import FakeClaude, FirstTurnFake

from agentd import config, providers, roles
from agentd.core import bus
from agentd.models import Agent, RunStatus
from agentd.providers import kit
from agentd.providers.base import RunContext
from agentd.providers.claude import ownership
from agentd.runner import IDENTITY_LINES, identity_section, prepare_workspace, system_prompt
from agentd.service import Orchestrator

FAKES = "fake=fakeprovider:FakeProvider,claude=fakeprovider:FakeClaude"


@pytest.fixture
def claude(orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch) -> str:
    """FakeClaude as `claude` (owned paths need a provider that enforces them)."""
    monkeypatch.setenv("ORCH_PROVIDERS", FAKES)
    monkeypatch.setitem(providers.PROVIDERS, "claude", FakeClaude())
    monkeypatch.setattr(Orchestrator, "_launch", lambda self, run: None)
    return project


def test_the_team_section_lists_the_team_with_roles_owned_paths_and_the_rules(
    orch: Orchestrator, claude: str
) -> None:
    lead = orch.create_agent(claude, name="lead", role="lead", provider="claude")
    api = orch.create_agent(
        claude, name="api", provider="claude", parent_id=lead.id, share_with=lead.id,
        owned_paths=["src/api/"],
    )  # fmt: skip
    web = orch.create_agent(
        claude, name="web", provider="claude", parent_id=lead.id, share_with=lead.id,
        owned_paths=["src/web/", "docs/web.md"],
    )  # fmt: skip
    stranger = orch.create_agent(claude, name="stranger", role="lead", provider="claude")

    section = bus.team_prompt(orch.store, orch.agent(api.id))

    assert section.startswith("## Team\n")
    assert f"- `{lead.id}` (lead): your lead" in section
    assert f"- `{web.id}` (worker): owns src/web/, docs/web.md" in section
    assert "You own src/api/" in section
    assert f"`{api.id}`" not in section
    assert stranger.id not in section
    for rule in ("post_message", "read_inbox", "2000 characters", ".agents/notes/", "blocking"):
        assert rule in section
    assert len(section.splitlines()) <= 12


def test_a_lead_sees_everyone_below_it(orch: Orchestrator, claude: str) -> None:
    lead = orch.create_agent(claude, name="lead", role="lead", provider="claude")
    worker = orch.create_agent(claude, name="w", provider="claude", parent_id=lead.id)

    section = bus.team_prompt(orch.store, orch.agent(lead.id))

    assert f"- `{worker.id}` (worker)" in section and "your lead" not in section


def test_an_agent_without_a_team_gets_no_team_section(orch: Orchestrator, claude: str) -> None:
    alone = orch.create_agent(claude, name="alone", role="lead", provider="claude")

    assert bus.team_prompt(orch.store, orch.agent(alone.id)) == ""


def test_a_long_roster_is_cut_with_a_pointer_to_list_team(orch: Orchestrator, claude: str) -> None:
    lead = orch.create_agent(claude, name="lead", role="lead", provider="claude")
    for n in range(bus.TEAM_LINES + 3):
        orch.create_agent(claude, name=f"w{n}", provider="claude", parent_id=lead.id)

    section = bus.team_prompt(orch.store, orch.agent(lead.id))

    assert sum(line.startswith("- `") for line in section.splitlines()) == bus.TEAM_LINES
    assert "and 3 more (list_team)" in section


def test_a_members_owned_paths_are_cut(orch: Orchestrator, claude: str) -> None:
    lead = orch.create_agent(claude, name="lead", role="lead", provider="claude")
    paths = [f"src/m{n}/" for n in range(bus.OWNED_SHOWN + 2)]
    orch.create_agent(claude, name="w", provider="claude", parent_id=lead.id, owned_paths=paths)

    section = bus.team_prompt(orch.store, orch.agent(lead.id))

    shown = ", ".join(paths[: bus.OWNED_SHOWN])
    assert f"owns {shown} and 2 more" in section and paths[-1] not in section


# -- identity ------------------------------------------------------------------------------


def agent(cwd: Path, owned: list[str] | None = None) -> Agent:
    return Agent(
        id="api-1a2b", project="p", name="api", role="worker", provider="claude", cwd=str(cwd),
        owned_paths=json.dumps(owned) if owned else None,
    )  # fmt: skip


def write_identity(cwd: Path, agent_id: str, text: str) -> Path:
    path = cwd / config.identity_path(agent_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def test_without_an_identity_file_the_agent_is_asked_to_keep_one(tmp_path: Path) -> None:
    section = identity_section(agent(tmp_path))

    assert section.startswith("## Identity\n")
    assert ".agents/identity/api-1a2b.md" in section and "5 to 15 lines" in section


def test_the_identity_file_is_in_the_section_cut_at_its_line_limit(tmp_path: Path) -> None:
    lines = [f"line {n}" for n in range(IDENTITY_LINES + 4)]
    write_identity(tmp_path, "api-1a2b", "\n".join(lines))

    section = identity_section(agent(tmp_path))

    assert f"line {IDENTITY_LINES - 1}\n" in section and f"line {IDENTITY_LINES}" not in section
    assert f"[cut at {IDENTITY_LINES} lines]" in section


def test_the_system_prompt_carries_the_team_and_the_identity(tmp_path: Path) -> None:
    prompt = system_prompt(
        agent(tmp_path), None, roles.load("worker"), bot_coauthor=False,
        team="## Team\nyour team", identity="## Identity\nwho you are",
    )  # fmt: skip

    assert prompt.index("## Context") < prompt.index("## Team") < prompt.index("## Identity")


def test_an_agent_with_owned_paths_may_also_write_its_identity_file(tmp_path: Path) -> None:
    root, paths = ownership(agent(tmp_path, ["src/api/"])) or ("", [])

    assert paths == ["src/api/", config.identity_path("api-1a2b")]


# -- re-injection --------------------------------------------------------------------------


def ctx(tmp_path: Path, *, session: str | None, compact: bool = False) -> RunContext:
    resumed = agent(tmp_path)
    resumed.session_id = session
    return RunContext(
        agent=resumed, prompt="go on", system_prompt="ROLE\n\n## Identity\nwho", scratch=tmp_path,
        identity="## Identity\nwho", compact_below=1000 if compact else None,
    )  # fmt: skip


def test_a_cli_without_a_system_prompt_gets_the_identity_back_on_a_resumed_turn(
    tmp_path: Path,
) -> None:
    assert kit.with_role_prefix(ctx(tmp_path, session=None)).startswith("ROLE")
    assert kit.with_role_prefix(ctx(tmp_path, session="s1")) == "## Identity\nwho\n\n---\n\ngo on"
    assert kit.with_role_prefix(ctx(tmp_path, session="s1", compact=True)) == "go on"


def turn(orch: Orchestrator, agent_id: str, prompt: str):
    orch.send(agent_id, prompt)
    done, _ = orch.wait([agent_id], timeout=30)
    assert done, "agent did not finish in time"
    run = orch.store.runs_of(agent_id)[-1]
    assert run.status is RunStatus.DONE, run.error
    return run


def test_the_identity_is_given_again_after_a_resume(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """With a CLI that has no system-prompt option: the resumed turn's prompt carries it."""
    monkeypatch.setenv(
        "ORCH_PROVIDERS", "fake=fakeprovider:FakeProvider,fake-codex=fakeprovider:FirstTurnFake"
    )
    monkeypatch.setitem(providers.PROVIDERS, "fake-codex", FirstTurnFake())
    worker = orch.create_agent(project, provider="fake-codex", worktree=False)
    write_identity(Path(worker.cwd), worker.id, "I am the API worker, on the login endpoint.")
    turn(orch, worker.id, "first")

    run = turn(orch, worker.id, "second")

    seen = json.loads((config.run_dir(run.id) / "ctx.json").read_text())
    assert seen["session_id"], "the second turn resumes the session"
    assert "I am the API worker, on the login endpoint." in seen["system_prompt"]
    assert seen["prompt"].startswith("## Identity\n")
    assert seen["prompt"].endswith("---\n\nsecond")
    assert "I am the API worker, on the login endpoint." in seen["prompt"]


# -- kept out of commits -------------------------------------------------------------------


def porcelain(cwd: Path) -> str:
    return subprocess.run(
        ["git", "-C", str(cwd), "status", "--porcelain", "--untracked-files=all"],
        check=True, capture_output=True, text=True,
    ).stdout  # fmt: skip


def test_a_worktree_agents_identity_file_and_notes_stay_out_of_git_status(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(Orchestrator, "_launch", lambda self, run: None)
    worker = orch.create_agent(project, name="api")
    assert worker.owns_worktree

    prepare_workspace(worker, orch.project(project))
    cwd = Path(worker.cwd)
    write_identity(cwd, worker.id, "I am the API worker.")
    (cwd / bus.NOTES_DIR).mkdir(parents=True, exist_ok=True)
    (cwd / bus.NOTES_DIR / "design.md").write_text("a long note")

    assert porcelain(cwd) == ""
    (cwd / "src.py").write_text("x = 1\n")
    assert porcelain(cwd) == "?? src.py\n"  # the agent's real work still shows


def test_an_agent_in_the_repository_itself_keeps_them_out_too(repo: Path) -> None:
    prepare_workspace(agent(repo), None)
    write_identity(repo, "api-1a2b", "I am the API worker.")

    assert porcelain(repo) == ""


def test_a_gitignore_already_there_is_kept(repo: Path) -> None:
    kept = repo / config.IDENTITY_DIR / ".gitignore"
    kept.parent.mkdir(parents=True)
    kept.write_text("draft-*\n")

    prepare_workspace(agent(repo), None)

    assert kept.read_text() == "draft-*\n"
    assert (repo / bus.NOTES_DIR / ".gitignore").read_text() == "*\n"


def test_a_working_directory_outside_git_gets_no_agents_folder(tmp_path: Path) -> None:
    prepare_workspace(agent(tmp_path), None)

    assert not (tmp_path / ".agents").exists()


def test_nothing_is_written_through_a_linked_folder(tmp_path: Path, repo: Path) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    (repo / ".agents").mkdir()
    (repo / config.IDENTITY_DIR).symlink_to(outside)

    prepare_workspace(agent(repo), None)

    assert list(outside.iterdir()) == []
    assert (repo / bus.NOTES_DIR / ".gitignore").exists()
