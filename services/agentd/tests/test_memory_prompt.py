"""What agents read of memory (memory_prompt.py): the Memory section of every system prompt,
entries with `paths` routed by owned paths, the precedence of the locations, the cap, and the
memory_read tool."""

from __future__ import annotations

import datetime as dt
from pathlib import Path

import pytest
from fakeprovider import FakeClaude

from agentd import mcp_server, memory, memory_prompt, providers, roles, runner
from agentd.errors import OrchestratorError
from agentd.memory import MemoryRefused, Scope
from agentd.models import Agent
from agentd.providers import kit
from agentd.runner import system_prompt
from agentd.service import Orchestrator

DAY = dt.date(2026, 12, 14)


def write(repo: Path | None, scope: Scope = Scope.PROJECT, **fields: object) -> memory.Entry:
    values: dict[str, object] = {
        "topic": "typography",
        "title": "Fonts are Inter",
        "body": "Use Inter for every font.",
        "type": "preference",
        "source": "all fonts should be like this",
        "origin": "owner, task fix-login-3f2a",
        "today": DAY,
    }
    values.update(fields)
    return memory.write(scope, repo if scope is not Scope.USER else None, **values)  # type: ignore[arg-type]


def seen(repo: Path | None, owned: list[str] | None = None) -> list[tuple[Scope, str]]:
    return [(e.scope, e.id) for e in memory_prompt.visible(repo, owned, today=DAY)]


# -- routing by paths ----------------------------------------------------------------------


def test_an_entry_with_paths_goes_only_to_agents_whose_owned_paths_it_reaches(repo: Path) -> None:
    write(repo, title="Web uses Inter", body="Inter in the web app.", paths="apps/web/**")
    write(repo, title="Tabs not spaces", body="Indent with tabs.")

    assert seen(repo, ["apps/web/src/"]) == [
        (Scope.PROJECT, "web-uses-inter"), (Scope.PROJECT, "tabs-not-spaces"),
    ]  # fmt: skip
    assert seen(repo, ["apps/web/page.tsx"])[0] == (Scope.PROJECT, "web-uses-inter")
    assert seen(repo, ["apps/api/"]) == [(Scope.PROJECT, "tabs-not-spaces")]


def test_an_agent_without_owned_paths_sees_every_entry(repo: Path) -> None:
    write(repo, title="Web uses Inter", body="Inter in the web app.", paths="apps/web/**")

    assert seen(repo, None) == [(Scope.PROJECT, "web-uses-inter")]


def test_superseded_and_expired_entries_are_left_out(repo: Path) -> None:
    old = write(repo, expires=DAY)
    write(repo, title="Fonts are Geist", body="Use Geist.", replaces=old.id)
    write(repo, title="Short-lived", body="Until today only.", expires=DAY)

    assert seen(repo) == [(Scope.PROJECT, "fonts-are-geist"), (Scope.PROJECT, "short-lived")]
    assert memory_prompt.visible(repo, None, today=DAY + dt.timedelta(days=1))[0].id == (
        "fonts-are-geist"
    )
    assert len(memory_prompt.visible(repo, None, today=DAY + dt.timedelta(days=1))) == 1


# -- precedence ----------------------------------------------------------------------------


def test_private_overrides_project_which_overrides_user(repo: Path) -> None:
    write(repo, Scope.USER, body="User: Helvetica.")
    write(repo, Scope.PROJECT, body="Project: Inter.")
    write(repo, Scope.PRIVATE, body="Private: Geist.")
    write(repo, Scope.USER, title="Short answers", body="Keep answers short.")

    assert seen(repo) == [(Scope.PRIVATE, "fonts-are-inter"), (Scope.USER, "short-answers")]


def test_learned_is_between_private_and_project(repo: Path) -> None:
    write(repo, Scope.PROJECT, body="Project: Inter.")
    write(repo, Scope.LEARNED, body="Learned: Geist.")
    assert seen(repo) == [(Scope.LEARNED, "fonts-are-inter")]
    write(repo, Scope.PRIVATE, body="Private: Helvetica.")
    assert seen(repo) == [(Scope.PRIVATE, "fonts-are-inter")]


def test_project_overrides_user_without_a_private_entry(repo: Path) -> None:
    write(repo, Scope.USER, body="User: Helvetica.")
    write(repo, Scope.PROJECT, body="Project: Inter.")

    assert seen(repo) == [(Scope.PROJECT, "fonts-are-inter")]


def test_a_user_entry_marked_global_overrides_the_project(repo: Path) -> None:
    user = write(repo, Scope.USER, body="User: Helvetica.")
    memory.edit(Scope.USER, None, user.id, {"global": True}, today=DAY)
    write(repo, Scope.PROJECT, body="Project: Inter.")
    write(repo, Scope.PRIVATE, body="Private: Geist.")

    assert seen(repo) == [(Scope.USER, "fonts-are-inter")]


def test_an_entry_routed_away_does_not_override(repo: Path) -> None:
    write(repo, Scope.USER, body="User: Helvetica.")
    write(repo, Scope.PROJECT, body="Inter in the web app.", paths="apps/web/**")

    assert seen(repo, ["apps/api/"]) == [(Scope.USER, "fonts-are-inter")]


def test_without_a_project_only_user_memory_is_read(repo: Path) -> None:
    write(repo, Scope.USER, title="Short answers", body="Keep answers short.")
    write(repo, Scope.PROJECT)

    assert seen(None) == [(Scope.USER, "short-answers")]


# -- the global field ----------------------------------------------------------------------


def test_global_round_trips_through_the_topic_file(repo: Path) -> None:
    user = write(repo, Scope.USER)
    stored = memory.edit(Scope.USER, None, user.id, {"global": True}, today=DAY)

    assert stored.is_global
    assert "- global: true\n" in (memory.root(Scope.USER, None) / "typography.md").read_text()
    assert memory.read(Scope.USER, None)[0].is_global
    assert not memory.edit(Scope.USER, None, user.id, {"global": False}, today=DAY).is_global
    assert "global" not in (memory.root(Scope.USER, None) / "typography.md").read_text()


def test_global_by_hand_on_a_project_or_private_entry_is_ignored(repo: Path) -> None:
    write(repo, Scope.PROJECT, body="Project: Inter.")
    write(repo, Scope.PRIVATE, body="Private: Geist.")
    topic = memory.root(Scope.PROJECT, repo) / "typography.md"
    topic.write_text(
        topic.read_text().replace("- status: active", "- global: true\n- status: active")
    )

    assert not memory.read(Scope.PROJECT, repo)[0].is_global
    assert seen(repo) == [(Scope.PRIVATE, "fonts-are-inter")]


def test_an_entry_without_a_body_by_hand_is_listed_by_its_title(repo: Path) -> None:
    write(repo)
    topic = memory.root(Scope.PROJECT, repo) / "typography.md"
    topic.write_text(topic.read_text().replace("Use Inter for every font.", ""))

    section = memory_prompt.section(memory_prompt.visible(repo, None, today=DAY))

    assert "- project typography.md#fonts-are-inter: Fonts are Inter (preference," in section


def test_only_a_user_entry_can_be_global(repo: Path) -> None:
    entry = write(repo, Scope.PROJECT)

    with pytest.raises(MemoryRefused, match="only user"):
        memory.edit(Scope.PROJECT, repo, entry.id, {"global": True}, today=DAY)
    with pytest.raises(MemoryRefused, match="global must be"):
        memory.edit(Scope.PROJECT, repo, entry.id, {"global": "yes"}, today=DAY)


# -- the section ---------------------------------------------------------------------------


def test_the_section_lists_each_entry_with_its_scope_and_last_validated(repo: Path) -> None:
    write(repo, Scope.USER, title="Short answers", body="Keep answers short.\nNo preamble.")
    write(repo, Scope.PRIVATE, topic="tone", title="Plain words", body="Say it plainly.")

    section = memory_prompt.section(memory_prompt.visible(repo, None, today=DAY))

    assert section.startswith("## Memory\n")
    assert "over project over user, unless a user" in section and "memory_read" in section
    assert (
        "- private tone.md#plain-words: Plain words (preference, validated 2026-12-14):"
        " Say it plainly." in section
    )
    assert "- user typography.md#short-answers: Short answers" in section
    assert "No preamble." not in section  # the first line only: memory_read has the rest
    assert section.index("private tone.md") < section.index("user typography.md")


def test_a_global_entry_is_marked(repo: Path) -> None:
    user = write(repo, Scope.USER)
    memory.edit(Scope.USER, None, user.id, {"global": True}, today=DAY)

    section = memory_prompt.section(memory_prompt.visible(repo, None, today=DAY))

    assert "(preference, global, validated 2026-12-14)" in section


@pytest.mark.parametrize(
    "error", [OSError("denied"), UnicodeDecodeError("utf-8", b"\xff", 0, 1, "bad")]
)
def test_memory_that_cannot_be_read_leaves_the_section_out(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch, error: Exception
) -> None:
    def fail(*args: object) -> None:
        raise error

    monkeypatch.setattr(memory_prompt, "visible", fail)
    agent = orch.create_agent(project, name="api")
    run = orch.store.add_run(agent.id, "go")

    assert runner.memory_section(orch.store, run.id, agent, orch.project(project)) == ""
    assert "memory not read" in orch.store.events(agent.id)[-1].text


def test_no_entries_no_section() -> None:
    assert memory_prompt.section([]) == ""


def test_the_section_keeps_to_the_cap_dropping_the_lowest_precedence(
    repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(memory_prompt, "MAX_LINES", 3)
    for n in range(3):
        write(repo, Scope.USER, title=f"User {n}", body=f"User rule {n}.")
    write(repo, Scope.PROJECT, title="Project rule", body="Project rule.")

    section = memory_prompt.section(memory_prompt.visible(repo, None, today=DAY))
    entries = [line for line in section.splitlines() if line.startswith("- ")]

    assert len(entries) == 3
    assert entries[0].startswith("- project ")
    assert "user-2" not in section
    assert "1 more entry left out" in section and "memory_read" in section


def test_the_section_keeps_to_the_byte_cap(repo: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(memory_prompt, "MAX_BYTES", 120)
    for n in range(3):
        write(repo, Scope.USER, title=f"User {n}", body=f"User rule {n}.")

    section = memory_prompt.section(memory_prompt.visible(repo, None, today=DAY))

    assert len([line for line in section.splitlines() if line.startswith("- ")]) < 3
    assert "left out" in section


def test_the_system_prompt_carries_the_memory_before_the_identity(tmp_path: Path) -> None:
    agent = Agent(
        id="api-1a2b", project=None, name="api", role="worker", provider="claude", cwd=str(tmp_path)
    )
    prompt = system_prompt(
        agent, None, roles.load("worker"), bot_coauthor=False,
        team="## Team\nyour team", memory="## Memory\nremember", identity="## Identity\nwho",
    )  # fmt: skip

    assert prompt.index("## Team") < prompt.index("## Memory") < prompt.index("## Identity")


# -- memory_read ---------------------------------------------------------------------------


def test_memory_read_returns_a_topics_entries_in_full(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(
        "ORCH_PROVIDERS", "fake=fakeprovider:FakeProvider,claude=fakeprovider:FakeClaude"
    )
    monkeypatch.setitem(providers.PROVIDERS, "claude", FakeClaude())
    monkeypatch.setattr(Orchestrator, "_launch", lambda self, run: None)
    repo = Path(orch.project(project).path)
    write(repo, title="Short answers", body="Keep answers short.\nNo preamble.")
    write(repo, title="Web uses Inter", body="Inter in the web app.", paths="apps/web/**")
    write(repo, topic="tone", title="Plain words", body="Say it plainly.")
    agent = orch.create_agent(project, name="api", provider="claude", owned_paths=["apps/api/"])

    read = orch.memory_read(agent.id, "project", "typography")

    assert [e["id"] for e in read["entries"]] == ["short-answers"]  # routed as in the prompt
    assert read["entries"][0]["body"] == "Keep answers short.\nNo preamble."
    assert read["entries"][0]["last_validated"] == "2026-12-14"
    assert orch.memory_read(agent.id, "project", "") == {
        "scope": "project", "topics": ["tone", "typography"],
    }  # fmt: skip


def test_memory_read_without_an_agent_reads_user_memory_only(
    orch: Orchestrator, project: str
) -> None:
    write(None, Scope.USER, title="Short answers", body="Keep answers short.", today=None)

    assert [e["id"] for e in orch.memory_read(None, "user", "typography")["entries"]] == [
        "short-answers"
    ]
    with pytest.raises(OrchestratorError, match="needs a project"):
        orch.memory_read(None, "project", "typography")


def test_memory_read_refuses_a_bad_topic_or_scope(orch: Orchestrator, project: str) -> None:
    with pytest.raises(OrchestratorError, match="topic"):
        orch.memory_read(None, "user", "../secrets")
    with pytest.raises(OrchestratorError, match="scope"):
        orch.memory_read(None, "team", "typography")


def test_every_agent_gets_the_memory_read_tool() -> None:
    assert "memory_read" in kit.MESSAGING_TOOLS
    assert "memory_read" in {t.name for t in mcp_server.server._tool_manager.list_tools()}
